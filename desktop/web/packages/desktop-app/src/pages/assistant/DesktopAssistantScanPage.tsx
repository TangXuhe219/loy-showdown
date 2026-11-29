/**
 * /assistant/scan 桌面截图识别页（W7/E2 建；W11/J1 接通 OCR 全链路；W34/6F 识别链升级）。
 *
 * web-app 的 BattleAssistantScanPage 为占位页（拍摄/上传按钮 disabled，浏览器沙箱无原生通道）；
 * 桌面端原生能力齐备（Tauri capture_window / capture_screen / ocr_region），以桌面定制页
 * 在路由层替换占位页（不改 web-app 源）。交互语义对齐 Flutter battle_assistant_scan_page
 * 的规划功能（截图 → OCR + 精灵库匹配 → 识别双方阵容；参考端为占位页，细节以本页桌面实现为准）：
 * - 目标进程名输入（localStorage 键 TARGET_PROCESS_KEY，与 W2 设置批约定互通）
 * - 「截取目标窗口」（capture_window，ADR-018 默认语义）/「截取整屏」（capture_screen）+ 预览
 *   （2026-10-28：全局截图热键冻结退化，不再注册；本页仅按钮手动截图）
 * - J1 识别链路：按截图分辨率自动选标定档位（assets/config/regions_*.json，经
 *   default_assets_config_dir + load_region_config）→ 场景页签 + 区域勾选 → 识别
 *   （text/number 走 ocr_region=pytesseract；avatar 走 pHash+颜色两级兜底匹配 head_phash_index，
 *   复用 lib/recognitionPreview 管线）→ 预览叠加 + 结果列表
 * - W34/6F-2：场景自动识别（lib/sceneDetector，技能栏 OCR 互斥信号 → 页签自动切换 + 置信度）
 * - W34/6F-1：battle/battle_7skills 战场识别（lib/battleFieldRecognition：双方场上精灵 →
 *   阵容索引、HP%、技能名+伤害、dHash 帧差跳帧）+ 结果摘要卡；识别完成即自动推浮窗镜像
 *   （7B-2，对齐参考端识别完成即 showBattleOverlay），「推送浮窗镜像」按钮保留为手动重推
 * - W34/6F-3：首发场景识别结果「确认导入建队」出口（TeamScanHandoff → /teams/new 预填，
 *   对齐参考端 lineup_scan_result_page 逐槽确认语义；TeamEditPage 不直改）；
 *   并挂载浮窗首发确认建队 relay（7B-3：assistantLineupFlow 确认广播 → 本窗导航）
 * - W34/6F-5：调试实时卡（自动场景/段位/阶段/区域成功数，对齐 windows_recognition_debug_card）
 * - 精度以现有 ocr_region 能力为界：OCR 依赖本机 Python+Tesseract（tools/ocr/windows_ocr.py），
 *   打包态随包资产/识别引擎差距已记录未硬造
 * - 批9B：样本贡献链接线（接线区与 9A 错峰协调）——识别成功自动入队（首发/战场帧 +
 *   12 槽标签 + JPEG 重编码）、「确认导入」补采 corrected 纠正帧、对局中抑制经
 *   W51 会话状态机单例零侵入同步（ENDED 释放点统一 flush）；自动链帧捕获挂账
 *   （标签流在 assistantAutoPoller.ts 内，归 9A 所有权，待暴露钩子）
 * - t4：手动扫描页与自动链共用同一引擎会话（消除双轨）——经 assistantAutoPoller 共享面
 *   （setSharedRosters / ensureSharedEngineSession / ensureSharedBannerDriver /
 *   getEngineSessionState / syncEngineHpFromField / resetSharedEngineSession）接线；本页
 *   不再自持 bannerDriver/mirrorTurn 副本，横幅推进 = 引擎真实回合（battleStepBoth +
 *   pending 自愈），引擎不可用/错位降级时该函数内回落展示层计数。
 * 挂载（主控/W1 相位交棒后）：App.tsx 路由块 Edit 追加
 * `<Route path="/assistant/scan" element={<DesktopAssistantScanPage />} />`。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Camera, Image as ImageIcon, Monitor, Settings2, Send, Wand2 } from 'lucide-react';
import { colors, spacing, tint, typography, HarmonyCard, ToastProvider, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { invoke } from '@tauri-apps/api/core';
import {
  DEFAULT_TARGET_PROCESS,
  captureDataUrlToJpeg,
  diagLog,
  getTargetProcessName,
  isSampleContributionEnabled,
  isSamplePushEnabled,
  isTauri,
  setTargetProcessName,
  type WindowCapture,
} from '@/lib/assistantCapture';
// 批9B：样本贡献链（识别成功入队 + 确认导入纠正帧 + 对局中抑制消费 9A 会话状态机）
// 批10B-5：贡献器/入队单例收敛至 assistantBackgroundBoot（主窗常驻，与后台挂载共享实例）
import {
  buildCorrectedCaptureInput,
  buildCorrectedLabels,
  buildRecognitionLabels,
} from '@/lib/assistantSampleContributor';
import {
  enqueueFrameSample,
  ensureSampleContributor,
} from '@/lib/assistantBackgroundBoot';
import { pushBattleState, startAssistantOverlayBridge } from '@/lib/assistantOverlayBridge';
import { DESKTOP_APP_VERSION } from '@/lib/appVersion';
import { useAssistantCapture } from './useAssistantCapture';
import {
  CALIB_FILES,
  SCENE_LABELS,
  matchCalibGeometry,
  parseConfig,
  type RegionConfig,
  type RegionDefinition,
  type RegionScene,
} from '@/lib/regionCalibration';
import {
  AVATAR_MATCH_MIN_CONFIDENCE,
  formatDisplayText,
  loadHeadPhashIndex,
  recognizeRegions,
  type PhashEntry,
  type RecognitionPreviewResult,
} from '@/lib/recognitionPreview';
import { detectScene, type SceneDetection } from '@/lib/sceneDetector';
import {
  fieldToBattleStateJson,
  probeRandomIndicators,
  recognizeBattleField,
  type BattleFieldRecognitionResult,
} from '@/lib/battleFieldRecognition';
// 8B-3：区域/模板热更链（regions_override 优先加载 + /phash/latest 12h 节流热更）
import {
  checkAndApplyRemoteTemplates,
  loadRegionConfigWithOverride,
} from '@/lib/assistantTemplateUpdater';
// 8B-4：敌方配置自动匹配（L1 整队/L2 单精灵/G5 wiki 常见配装兜底；网关可达时）
import {
  buildEnemyMatchPets,
  matchEnemyConfigs,
  wikiFallbackForForm,
  type EnemyPetConfig,
} from '@/lib/assistantEnemyConfigMatcher';
import {
  buildCatalogNameIndex,
  toCorrectedSlotInputs,
} from '@/lib/assistantLineupFlow';
// 批10B-3①：首发随机槽问号角标像素证据（Rust detect_question_mark 同阈值移植）
import { probeStarterRandomSlots } from '@/lib/randomSlotEvidence';
// W51/9A：自动轮询循环（热键启停 + 三态节奏 + 会话状态机 + 引擎推进）挂载与状态订阅
// t4：引擎会话共享面（本页与自动链共用同一引擎会话，消除双轨）——本页不再自持
// bannerDriver/mirrorTurn 副本，横幅推进经共享驱动走引擎真实回合。
import {
  desktopSceneToSessionScene,
  ensureSharedBannerDriver,
  ensureSharedEngineSession,
  getAssistantAutoLoopState,
  getEngineSessionState,
  notifyEnemyRandomIndicator,
  onAssistantAutoLoopState,
  resetSharedEngineSession,
  setSharedRosters,
  startAssistantAutoLoop,
  syncEngineHpFromField,
  toggleAssistantAutoLoop,
  type AssistantAutoLoopState,
} from '@/lib/assistantAutoPoller';
import { loadPetCatalog, type PetFamily } from '@web/data/petCatalog';
import { getAccessToken } from '@web/stores/authStore';
import { getConfiguredServerUrl } from '@/lib/gatewayConfig';
// 7B-4：槽位构建/管线收敛到 lib 单源（原「浮窗首发确认 → 建队交接 relay」已按
// Android ADR-032 S2a 废弃：确认 = 首发分析，不再由浮窗触发建队导出）
import { buildTeamSlotsFromNames, candidateProfileFiles } from '@/lib/assistantLineupFlow';
import { saveScanHandoff } from '@web/data/teamStore';

/** 首发场景双方阵容名（建队出口 + 战场 roster 匹配共用；null = 该槽未识别到）。
 * 批10B-3④：附槽级随机标记（random_mark 问号角标像素探针产物），确认纠正帧随槽传真实 isRandom。 */
interface LineupRosters {
  my: (string | null)[];
  enemy: (string | null)[];
  myRandom?: boolean[];
  enemyRandom?: boolean[];
}

/** RegionConfig.regions 记录 → 带 id 的区域定义列表（按配置顺序）。 */
function configToDefinitions(config: RegionConfig): RegionDefinition[] {
  return Object.entries(config.regions).map(([id, r]) => ({ id, ...r }));
}

// ── 批9B 样本贡献链接线区（相位2：W51/9A-2 会话状态机已落地，本区消费其单例状态） ──
// 批10B-5：贡献器单例与入队实现收敛至 lib/assistantBackgroundBoot（主窗常驻挂载共享），
// 本页仅保留调用点（enqueueFrameSample/ensureSampleContributor）——冷启动未访问本页时，
// 抑制同步/周期 flush/纠正帧 relay 照常工作。

function ScanBody() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { capturing, lastCapture, capture, applyCapture } = useAssistantCapture();

  // ── J1 识别链路状态 ──
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [configDir, setConfigDir] = useState<string>('');
  const [profileFile, setProfileFile] = useState<string>('');
  const [regionConfig, setRegionConfig] = useState<RegionConfig | null>(null);
  const [loadMsg, setLoadMsg] = useState<string>('');
  const [scene, setScene] = useState<RegionScene | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<RecognitionPreviewResult[]>([]);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeProgress, setRecognizeProgress] = useState({ done: 0, total: 0 });
  const [headWarn, setHeadWarn] = useState<string>('');
  const headIndexRef = useRef<PhashEntry[] | null>(null);

  // ── W34/6F 识别链升级状态 ──
  /** 最近一次场景自动识别结果（调试卡展示；6F-2）。 */
  const [sceneDetection, setSceneDetection] = useState<SceneDetection | null>(null);
  const [autoDetecting, setAutoDetecting] = useState(false);
  /** 战场识别结果（battle/battle_7skills 场景识别产物摘要；6F-1）。 */
  const [fieldResult, setFieldResult] = useState<BattleFieldRecognitionResult | null>(null);
  /** 战场链 skipped/failed 备注（success 时清空）。 */
  const [fieldNote, setFieldNote] = useState<string>('');
  /** 上一次战场截图 dHash（帧差跳帧；6F-1）。 */
  const lastFieldHashRef = useRef<string | null>(null);
  /** 首发场景双方阵容名（战场 roster 匹配 + 建队出口共用；6F-3）。 */
  const [lineupRosters, setLineupRosters] = useState<LineupRosters | null>(null);
  /** 建队出口逐槽勾选（true = 导入该槽；对齐参考端逐槽确认语义）。 */
  const [slotChecked, setSlotChecked] = useState<boolean[]>(() => Array.from({ length: 6 }, () => true));
  const [exporting, setExporting] = useState(false);

  // ── 8B-1 横幅事件→镜像推进 + 8B-4 敌方配置匹配状态 ──
  // t4：横幅驱动与镜像回合计数不再本页自持（原 bannerDriverRef/mirrorTurnRef 已移除），
  // 统一由 assistantAutoPoller 引擎会话共享面持有（ensureSharedBannerDriver /
  // getEngineSessionState / resetSharedEngineSession）——与自动链同一引擎会话，双轨消除。
  /** 横幅推进状态备注（advanced/waiting/degraded 人读；战场卡下方展示）。 */
  const [bannerNote, setBannerNote] = useState<string>('');
  /** 敌方配置自动匹配结果（槽位名 → 配置；null = 未匹配/不可用）。 */
  const [enemyConfigs, setEnemyConfigs] = useState<EnemyPetConfig[] | null>(null);
  /** 敌方匹配进行中标记。 */
  const [enemyMatching, setEnemyMatching] = useState(false);
  /** W51/9A 自动循环状态（热键/按钮启停反馈芯片）。 */
  const [autoState, setAutoState] = useState<AssistantAutoLoopState>(getAssistantAutoLoopState());

  /** 8B-3 模板热更（静默容错；12h 节流，命中新版时轻提示）。 */
  useEffect(() => {
    if (!isTauri()) return;
    void checkAndApplyRemoteTemplates().then((r) => {
      if (r.applied) toast(t('win_scan_template_updated', { version: r.version }), 'success');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // W51/9A-3 自动循环挂载（模块单例常驻）+ 状态芯片订阅（组件卸载循环不中断）
  useEffect(() => {
    startAssistantAutoLoop();
    return onAssistantAutoLoopState(setAutoState);
  }, []);

  useEffect(() => {
    startAssistantOverlayBridge();
  }, []);

  /** 整屏截图（capture_screen；与窗口截图同一预览管线，失败就地提示） */
  const captureFullscreen = async () => {
    try {
      const cap = await invoke<WindowCapture>('capture_screen');
      applyCapture(cap);
    } catch (e) {
      toast(t('win_assistant_capture_fail', { message: String(e) }), 'error');
    }
  };

  /**
   * 场景切换：默认勾选该场景全部区域（识别范围 = 勾选集）。
   * keepField=true（新截图自动加载档位路径）保留战场产物——参考端语义为「同帧复用
   * 上一次结果」，识别卡片不随截图替换消失；手动切页签（默认）则随场景复位。
   */
  const switchScene = (next: RegionScene, config: RegionConfig, keepField = false) => {
    setScene(next);
    const ids = Object.entries(config.regions)
      .filter(([, r]) => r.scene === next)
      .map(([id]) => id);
    setSelected(new Set(ids));
    setResults([]);
    if (!keepField) {
      setFieldResult(null);
      setFieldNote('');
    }
  };

  /** W34/6F-2 场景自动识别：技能栏 OCR 互斥信号 → 自动切页签 + 记录调试卡判定。 */
  const runSceneDetection = async () => {
    if (!lastCapture || !regionConfig) return;
    if (!lastCapture.path) {
      toast(t('win_scan_source_missing'), 'error');
      return;
    }
    setAutoDetecting(true);
    try {
      const det = await detectScene({
        screenshotPath: lastCapture.path,
        regions: configToDefinitions(regionConfig),
        natW: lastCapture.width,
        natH: lastCapture.height,
      });
      setSceneDetection(det);
      // `unknown`（无互斥信号）= 不驱动页签切换（对齐 Rust 场景枚举 Unknown 语义，防「无信号即当首发」）。
      // `vs_intro`（批1 VS 出场页鉴别）与 unknown 同为 no-op 家族：演出期不切页签。
      if (
        det.scene !== 'unknown' &&
        det.scene !== 'vs_intro' &&
        Object.values(regionConfig.regions).some((r) => r.scene === det.scene)
      ) {
        switchScene(det.scene, regionConfig);
      }
    } finally {
      setAutoDetecting(false);
    }
  };

  /** 加载首个有区域的场景作为默认（识别语义优先「首发」=双方阵容）。 */
  const defaultSceneOf = (config: RegionConfig): RegionScene => {
    if (Object.values(config.regions).some((r) => r.scene === 'lineup_selection')) {
      return 'lineup_selection';
    }
    return (Object.values(config.regions)[0]?.scene ?? 'lineup_selection') as RegionScene;
  };

  /** 按候选文件名链路加载标定档位（default_assets_config_dir + load_region_config）。 */
  const loadProfile = useCallback(
    async (cap: WindowCapture, fileName?: string) => {
      setResults([]);
      setRegionConfig(null);
      setScene(null);
      try {
        let dir = configDir;
        if (!dir) {
          dir = await invoke<string>('default_assets_config_dir');
          setConfigDir(dir);
        }
        if (!dir) {
          setLoadMsg(t('win_scan_assets_dir_missing'));
          return;
        }
        const candidates = fileName ? [fileName] : candidateProfileFiles(cap.width, cap.height);
        // 几何不匹配防护（2026-09-16）：判定当前截图与各标定档的几何一致性，命中非自洽档位
        // 时在加载消息后附警告（仅提示不阻断 —— 标定页需允许按任意档位调试识别，
        // 自动轮询链则直接判「不可信」拒用，见 loadCaptureRegions）。
        const geometry = matchCalibGeometry(cap.width, cap.height);
        let lastErr = '';
        for (const fname of candidates) {
          try {
            // 8B-3 regions_override 热更语义：override 目录优先直读（不缓存），回退同名内置文件
            const text = await loadRegionConfigWithOverride(dir, fname);
            const parsed = parseConfig(text);
            const count = Object.keys(parsed.regions).length;
            if (count === 0) {
              lastErr = t('win_scan_regions_empty', { file: fname });
              continue;
            }
            setProfileFile(fname);
            setRegionConfig(parsed);
            // 档位文件名内含当前分辨率 ⇒ 几何自洽（含 regions_override 自标定档）；否则须落在
            // 近档容差（2%）内，超容差提示比例可能错位（如 1924x1247 / 1915x1244 两种已弃用
            // 采集路径的几何均不在容差内，会走本警告）。
            const geometryWarn =
              !geometry.trusted && !fname.includes(`(${cap.width}x${cap.height})`)
                ? ` · ${t('win_scan_regions_geometry_mismatch', {
                    file: fname,
                    resolution: `${cap.width}x${cap.height}`,
                    deviation: `${(geometry.deviation * 100).toFixed(1)}%`,
                  })}`
                : '';
            setLoadMsg(t('win_scan_regions_loaded', { file: fname, count }) + geometryWarn);
            switchScene(defaultSceneOf(parsed), parsed, true);
            return;
          } catch (e) {
            lastErr = String(e);
          }
        }
        setLoadMsg(t('win_scan_regions_load_fail', { message: lastErr }));
      } catch (e) {
        setLoadMsg(t('win_scan_regions_load_fail', { message: String(e) }));
      }
    },
    [configDir, t],
  );

  /** 截图落定后自动加载档位（capture 路径与热键路径统一经 applyCapture）。 */
  useEffect(() => {
    if (lastCapture) void loadProfile(lastCapture);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastCapture?.path]);

  /** 手动切换档位（下拉选择固定文件）。 */
  const onManualProfile = async (fname: string) => {
    if (!lastCapture) return;
    await loadProfile(lastCapture, fname);
  };

  /** 头像特征索引懒加载（失败只警告，text/number 区域 OCR 不受影响）。 */
  const ensureHeadIndex = async (): Promise<PhashEntry[]> => {
    if (headIndexRef.current) return headIndexRef.current;
    try {
      const entries = await loadHeadPhashIndex();
      headIndexRef.current = entries;
      setHeadWarn('');
      return entries;
    } catch (e) {
      setHeadWarn(t('win_scan_head_index_fail', { message: String(e) }));
      return [];
    }
  };

  /** 执行识别：首发场景逐区域 OCR/匹配（进度实时）；battle 场景走 recognizeBattleField
   * 封装（7B-4 单源收敛：dHash 跳帧/区域 OCR/战场解析全在封装内），成功即自动推浮窗镜像
   * （7B-2，对齐参考端识别完成即 showBattleOverlay）。 */
  const runRecognize = async () => {
    if (!lastCapture || !regionConfig || !scene) return;
    const definitions = configToDefinitions(regionConfig).filter((r) => selected.has(r.id));
    if (definitions.length === 0) {
      toast(t('win_scan_no_selection'), 'error');
      return;
    }
    if (!lastCapture.path) {
      toast(t('win_scan_source_missing'), 'error');
      return;
    }
    const img = imgRef.current;
    if (!img) return;
    const isBattleScene = scene === 'battle' || scene === 'battle_7skills';
    setRecognizing(true);
    setResults([]);
    setFieldNote('');
    setRecognizeProgress({ done: 0, total: definitions.length });
    try {
      const headIndex = await ensureHeadIndex();
      if (isBattleScene) {
        // 战场链（7B-4 封装单源）：skipped（含 dHash 帧差）/failed 走备注可见语义
        const myRosterNames = (lineupRosters?.my ?? []).filter((n): n is string => Boolean(n));
        const { outcome, results: recResults, sourceHash } = await recognizeBattleField({
          imageEl: img,
          natW: lastCapture.width,
          natH: lastCapture.height,
          screenshotPath: lastCapture.path,
          regions: definitions,
          scene,
          headIndex,
          myRosterNames,
          enemyRosterNames: (lineupRosters?.enemy ?? []).filter((n): n is string => Boolean(n)),
          lastSourceHash: lastFieldHashRef.current,
          onProgress: (done, total, partial) => {
            setRecognizeProgress({ done, total });
            setResults(partial);
          },
        });
        if (outcome.kind !== 'success') {
          setFieldNote(outcome.reason);
          return;
        }
        lastFieldHashRef.current = sourceHash;
        setResults(recResults);
        setFieldResult(outcome.result);
        // 批9B-1 战场帧样本入队：标签 = 最近首发 roster 12 槽（Android 战斗帧同构）；
        // 无首发上下文（直接截到战斗帧）时跳过——稀疏标签不入训练集。场景名走
        // desktopSceneToSessionScene 单一映射点（标定层 battle → 契约层 battle_4skills，
        // 勿在此内联复制，否则值域演进时会与该映射漂移）。
        if (lineupRosters) {
          enqueueFrameSample({
            dataUrl: lastCapture.data_url,
            width: lastCapture.width,
            height: lastCapture.height,
            scene: desktopSceneToSessionScene(scene),
            labelsJson: buildRecognitionLabels(
              lineupRosters.my.map((n) => ({ petName: n ?? '', formId: '' })),
              lineupRosters.enemy.map((n) => ({ petName: n ?? '', formId: '' })),
              1,
            ),
          });
        }
        // ── 8B-1 横幅事件→镜像推进（对齐 Android consumeBannerEvents/tryAdvanceTurn）──
        // t4：接入与自动链同一引擎会话（assistantAutoPoller 共享面）——先播种引擎会话
        // （一场对局一次；前提缺失则保持 flat 识别态），再由共享横幅驱动推进；驱动
        // onAdvance = advanceEngineTurn：引擎活跃 → battleStepBoth 真实推进 + pending
        // 自愈 + 引擎 turn 入镜像；引擎不可用/错位降级 → 该函数内回落展示层 turn 计数。
        await ensureSharedEngineSession(outcome.result);
        const driver = ensureSharedBannerDriver();
        const meaningful = outcome.result.bannerEvents.filter(
          (e) => e.type !== 'unknown' || !e.droppedAsNoise,
        );
        const advance = driver.consumeFrame(meaningful, meaningful.length === 0);
        // 推进后读会话态：turn 引擎主导时取引擎回合号，否则展示层计数（与自动链同源判定）。
        const engineState = getEngineSessionState();
        if (advance.status === 'advanced') {
          setBannerNote(
            t('win_banner_turn_advanced', {
              turn: engineState.turn,
              mode: advance.placeholder ? t('win_banner_mode_placeholder') : t('win_banner_mode_both'),
            }),
          );
        } else if (advance.status === 'degraded') {
          setBannerNote(`${t('win_banner_degraded')}：${advance.reason}`);
        } else if (meaningful.length > 0) {
          setBannerNote(`${t('win_banner_turn_note')}：${advance.reason}`);
        } else {
          setBannerNote('');
        }
        // 8B-2 随机槽指示器探针（诊断日志保留）。批10B-3① 起置位源改为首发链
        // random_mark 问号角标像素探针（见首发分支）：battle 场景 indicator 区域
        // （存活=星星/随机=问号）OCR 不可读，「任意文本即敌方随机」为既有假阳性
        // 通路（普通星星图标 OCR 噪声即误置位），本批移除该置位接线。
        const probe = probeRandomIndicators(scene, recResults);
        if (probe.presentKeys.length > 0) {
          console.info(`[scan] G6 随机指示器区域出现(仅诊断): ${probe.presentKeys.join(', ')}`);
        }
        // 7B-2 识别完成自动推浮窗镜像（含 turn）；下方「推送浮窗镜像」按钮保留为手动重推。
        // t4：引擎主导（engineState.active）时镜像已由 battleStart/battleStepBoth 推引擎
        // DTO，识别 HP 仅走 fixHp 通道纠偏（不推 flat，防 flat 覆盖引擎 DTO）；引擎未主导
        // 才推 flat 识别镜像（诚实呈现识别值）——与自动链 recognizeBattleFrame 同语义。
        if (engineState.active) {
          syncEngineHpFromField(outcome.result);
        } else {
          await pushFieldToOverlay(outcome.result);
        }
        // ── 8B-4 敌方配置自动匹配（L1/L2/G5；网关+登录态可用时） ──
        void runEnemyConfigMatch();
      } else {
        // 首发链：勾选区域逐个 OCR/pHash 匹配（进度实时可见，单区域失败不中断整体）
        const acc: RecognitionPreviewResult[] = [];
        for (let i = 0; i < definitions.length; i++) {
          setRecognizeProgress({ done: i, total: definitions.length });
          // eslint-disable-next-line no-await-in-loop
          const one = await recognizeRegions({
            imageEl: img,
            natW: lastCapture.width,
            natH: lastCapture.height,
            screenshotPath: lastCapture.path,
            regions: [definitions[i]],
            headIndex,
          });
          acc.push(...one);
          setResults([...acc]);
        }
        setRecognizeProgress({ done: definitions.length, total: definitions.length });
        // 双方阵容名（建队出口 + 后续战场 roster 匹配共用）；批10B-3① 随机槽问号角标
        // 像素探针（全量区域定义上探测，与用户勾选无关）——敌方随机证据入会话
        // （notifyEnemyRandomIndicator → 会话 enemyHasRandom，对齐 Android「随机证据自
        // 首发识别层进入会话」；battle 场景 indicator OCR 不再作为置位源，见下）。
        // 2026-09-18：低置信猜测也作名透传（`bestCandidateName`）⇒ 该槽 roster 记「猜测名」而非空
        // （用户裁定：头像识别有准确率问题，低置信沿用作名，由协议推断覆盖）；此处低置信即上报
        // 猜测与置信度（与自动链 nameOf 同口径，禁静默；w2/w3 真帧校准距离分布以此为观测口径）。
        const nameOf = (regionId: string): string | null => {
          const r = acc.find((x) => x.regionId === regionId);
          const name = (r?.matchedName ?? r?.bestCandidateName ?? '').trim();
          if (r?.confidence != null && r.confidence < AVATAR_MATCH_MIN_CONFIDENCE) {
            diagLog('scan',
              `头像低置信猜测：${regionId} 置信 ${r.confidence.toFixed(2)} < ${AVATAR_MATCH_MIN_CONFIDENCE}，猜测「${name || '(无)'}」（该槽 roster 记 ${name ? '猜测名' : '空'}）`);
          }
          return name || null;
        };
        const randomSlots = probeStarterRandomSlots(
          img,
          lastCapture.width,
          lastCapture.height,
          configToDefinitions(regionConfig),
        );
        if (randomSlots.enemySlots.some(Boolean)) notifyEnemyRandomIndicator();
        const rosters: LineupRosters = {
          my: Array.from({ length: 6 }, (_, i) => nameOf(`left_pet_${i + 1}_avatar`)),
          enemy: Array.from({ length: 6 }, (_, i) => nameOf(`right_pet_${i + 1}_avatar`)),
          myRandom: [...randomSlots.mySlots],
          enemyRandom: [...randomSlots.enemySlots],
        };
        setLineupRosters(rosters);
        // 批9B-1 识别成功样本入队：12 槽标签（pet_name + form_id=matchedForm 对齐 Android
        // form_uid 字符串语义 + 槽级置信度），截图经 captureDataUrlToJpeg 重编码。
        // 2026-09-18：低置信猜测虽作名透传（`bestCandidateName`，供 roster / 面板），但**样本标签
        // 只收可信名**（`matchedName`）——低置信猜测不入训练集标签，避免污染训练（`matchedName`
        // 退化为「可信名」标记，仅供对准确性敏感的消费点使用；置信度仍如实入队供 w3 距离分布分析）。
        const sampleSlot = (prefix: 'left' | 'right', i: number) => {
          const r = acc.find((x) => x.regionId === `${prefix}_pet_${i + 1}_avatar`);
          return {
            petName: (r?.matchedName ?? '').trim(),
            formId: r?.matchedForm ?? '',
            confidence: r?.confidence ?? 1,
          };
        };
        enqueueFrameSample({
          dataUrl: lastCapture.data_url,
          width: lastCapture.width,
          height: lastCapture.height,
          scene: 'starter_select',
          labelsJson: buildRecognitionLabels(
            Array.from({ length: 6 }, (_, i) => sampleSlot('left', i)),
            Array.from({ length: 6 }, (_, i) => sampleSlot('right', i)),
            1,
          ),
        });
        setSlotChecked(Array.from({ length: 6 }, () => true));
        setFieldResult(null);
        // 新对局首发帧证据 → 注入本场 roster（引擎种子）+ 复位共享引擎会话
        // （对齐 Android starter_select 复位语义）。t4：本页与自动链共用同一引擎会话，
        // 复位经共享面进行，本页不再自持横幅驱动/回合计数副本。
        setSharedRosters({ my: rosters.my, enemy: rosters.enemy });
        resetSharedEngineSession();
        setBannerNote('');
        setEnemyConfigs(null);
      }
    } catch (e) {
      toast(t('win_assistant_capture_fail', { message: String(e) }), 'error');
    } finally {
      setRecognizing(false);
    }
  };

  /** W34/6F-3 建队出口：我方槽名（勾选过滤）→ 图鉴目录匹配（buildTeamSlotsFromNames，
   * 7B-3 与浮窗确认出口共用单源）→ TeamScanHandoff → /teams/new 预填。
   * Z-8：随机槽（探针命中或手动标记）不参与导入——随机精灵无确定图鉴名，导入即错配；
   * 标记本身经纠正帧上报（is_random）进入样本闭环。 */
  const confirmImportTeam = async () => {
    if (!lineupRosters) return;
    setExporting(true);
    try {
      const names = lineupRosters.my.map((n, i) =>
        slotChecked[i] && lineupRosters.myRandom?.[i] !== true ? n : null,
      );
      const slots = await buildTeamSlotsFromNames(names);
      const imported = slots.filter((s) => s.pet).length;
      if (imported === 0) {
        toast(t('win_scan_export_no_match'), 'error');
        return;
      }
      // 批9B-2 确认导入 = 人工纠偏 → 补采纠正帧入队（scene=starter_select_corrected，
      // meta.source=corrected，对齐 Android 面板确认补采语义）。勾选槽 = 正确标签随帧上报；
      // 未勾选槽与空名槽跳过（Android 未填槽位留空同构）；随机槽仅落 is_random 标记
      // （批10B-3④：槽级 isRandom 用 random_mark 问号角标探针真实值，对齐 Android
      // appendCorrectedSlots 随机占位语义）。form_id = formUid 字符串反查。
      // 失败静默不阻断建队（Android runCatching 同语义）。
      if (lastCapture) {
        void (async () => {
          if (!isSampleContributionEnabled() && !isSamplePushEnabled()) return;
          const c = await ensureSampleContributor();
          if (!c) return;
          const jpeg = await captureDataUrlToJpeg(lastCapture.data_url);
          if (!jpeg) return;
          const byName = buildCatalogNameIndex(await loadPetCatalog());
          const labelsJson = buildCorrectedLabels(
            toCorrectedSlotInputs(lineupRosters.my, lineupRosters.myRandom, (i) => slotChecked[i] === true),
            toCorrectedSlotInputs(lineupRosters.enemy, lineupRosters.enemyRandom),
            (name) => byName.get(name.trim())?.form.formUid ?? '',
          );
          const input = buildCorrectedCaptureInput({
            screenshotJpeg: jpeg,
            imageWidth: lastCapture.width,
            imageHeight: lastCapture.height,
            labelsJson,
            clientIdHint: await c.clientIdHint(),
            appVersion: DESKTOP_APP_VERSION,
            capturedAtMs: Date.now(),
          });
          if (input) await c.capture(input);
        })().catch(() => {});
      }
      // 交接契约复用 QR 扫描路径（sessionStorage，TeamEditPage /teams/new 消费一次后清除）
      saveScanHandoff({ name: t('team_scan_default_team_name'), slots, magicId: null });
      toast(t('win_scan_export_done', { num: imported }), 'success');
      navigate('/teams/new');
    } catch (e) {
      toast(t('win_assistant_capture_fail', { message: String(e) }), 'error');
    } finally {
      setExporting(false);
    }
  };

  /** 战场结果推送浮窗镜像（经既有 pushBattleState 通道）。
   * - 识别成功即自动调用（显式传入当帧 field，避免闭包 stale state）；本函数同时保留为
   *   按钮手动重推入口（不传参 → 取当前 fieldResult）。
   * - turn = 共享引擎会话回合（引擎主导时取引擎回合号，降级/无会话回落展示层计数，t4）。
   * - 注意：引擎主导时战场帧走 syncEngineHpFromField 而非本函数（防 flat 覆盖引擎 DTO）。 */
  const pushFieldToOverlay = async (
    field: BattleFieldRecognitionResult | null = fieldResult,
  ) => {
    if (!field) return;
    try {
      await pushBattleState(
        fieldToBattleStateJson(
          field,
          (lineupRosters?.my ?? []).filter((n): n is string => Boolean(n)),
          getEngineSessionState().turn,
        ),
      );
      toast(t('win_scan_field_push_ok'), 'success');
    } catch (e) {
      toast(t('win_assistant_capture_fail', { message: String(e) }), 'error');
    }
  };

  /** 8B-4 敌方配置自动匹配：识别名 → 图鉴目录反查 formUid → L1 整队/L2 单精灵/G5 兜底。
   * 网关未配置/未登录/敌方阵容不可见时静默跳过（结果清空）。 */
  const runEnemyConfigMatch = async () => {
    const enemyNames = (lineupRosters?.enemy ?? []).filter((n): n is string => Boolean(n));
    if (!getConfiguredServerUrl() || !getAccessToken() || enemyNames.length === 0) {
      setEnemyConfigs(null);
      return;
    }
    setEnemyMatching(true);
    try {
      const catalog = await loadPetCatalog();
      const byName = buildCatalogNameIndex(catalog as PetFamily[]);
      const pets = await buildEnemyMatchPets(enemyNames, async (name) => {
        const hit = byName.get(name.trim());
        if (!hit) return null;
        // G5 wiki 常见配装兜底（2026-10-14：携带率序 top-4 + 性格/天分；快照缺失回落空）
        const fb = await wikiFallbackForForm(hit.form);
        return {
          formUid: hit.form.formUid,
          fallbackSkills: fb?.skillNames ?? [],
          fallbackNature: fb?.natureName ?? null,
          fallbackIvs: fb?.ivValues ?? null,
        };
      });
      const matched = await matchEnemyConfigs(pets);
      setEnemyConfigs(
        [...matched.entries()].sort(([a], [b]) => a - b).map(([, cfg]) => cfg),
      );
    } catch {
      setEnemyConfigs(null);
    } finally {
      setEnemyMatching(false);
    }
  };

  const sceneDefinitions = regionConfig
    ? configToDefinitions(regionConfig).filter((r) => r.scene === scene)
    : [];
  const scenes: RegionScene[] = regionConfig
    ? (Object.keys(SCENE_LABELS) as RegionScene[]).filter((s) =>
        Object.values(regionConfig.regions).some((r) => r.scene === s),
      )
    : [];
  const resultById = new Map(results.map((r) => [r.regionId, r]));

  return (
    <HarmonyCard style={{ padding: spacing.xxl }}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: spacing.lg,
          textAlign: 'center',
        }}
      >
        {/* 目标进程配置（对齐 Flutter TargetAppConfig.targetProcessName 设置语义） */}
        <label
          data-testid="scan_process_row"
          style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 14, color: colors.text }}
        >
          <Settings2 size={16} color={colors.primary} />
          {t('win_assistant_target_process')}
          <input
            data-testid="scan_process_input"
            defaultValue={getTargetProcessName()}
            placeholder={DEFAULT_TARGET_PROCESS}
            onBlur={(e) => setTargetProcessName(e.target.value)}
            style={{
              width: 220,
              padding: '8px 12px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
            }}
          />
        </label>

        {/* 截图操作（窗口=ADR-018 默认语义；整屏=全屏兜底） */}
        <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            data-testid="scan_capture_window"
            onClick={() => void capture()}
            disabled={capturing || !isTauri()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '12px 24px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: isTauri() ? colors.primary : colors.surfaceSecondaryStrong,
              color: isTauri() ? '#fff' : colors.textTertiary, /* @theme-fixed: 主色按钮白字（isTauri 分支底色为 primary） */
              fontSize: 14,
              cursor: isTauri() ? (capturing ? 'wait' : 'pointer') : 'not-allowed',
            }}
          >
            <Camera size={14} />
            {capturing ? t('win_assistant_capturing') : t('win_assistant_capture_window')}
          </button>
          <button
            data-testid="scan_capture_screen"
            onClick={() => void captureFullscreen()}
            disabled={!isTauri()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '12px 24px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: isTauri() ? colors.text : colors.textTertiary,
              fontSize: 14,
              cursor: isTauri() ? 'pointer' : 'not-allowed',
            }}
          >
            <Monitor size={14} />
            {t('win_assistant_capture_screen')}
          </button>
        </div>

        {/* 2026-10-28 用户口径（CORR-BETA-002）：热键提示移除——全局热键已冻结退化
            （采集协议全自动，标定走开发侧标定页），本页用上方按钮手动截图即可。 */}

        {/* 截图预览 + 识别区域叠加（窗口/整屏路径共用；框=当前场景区域，点击勾选/取消） */}
        {lastCapture ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, alignItems: 'center' }}>
            <div
              data-testid="scan_capture_preview"
              style={{
                position: 'relative',
                maxWidth: 640,
                width: '100%',
                borderRadius: borderRadius.lg,
                overflow: 'hidden',
                border: `1px solid ${colors.border}`,
              }}
            >
              <img
                ref={imgRef}
                src={lastCapture.data_url}
                alt={lastCapture.title}
                style={{ display: 'block', width: '100%' }}
              />
              {sceneDefinitions.map((r) => {
                const isSelected = selected.has(r.id);
                const result = resultById.get(r.id);
                return (
                  <button
                    key={r.id}
                    data-testid={`scan_region_box_${r.id}`}
                    onClick={() =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(r.id)) next.delete(r.id);
                        else next.add(r.id);
                        return next;
                      })
                    }
                    title={`${r.name}（${r.id}）`}
                    style={{
                      position: 'absolute',
                      left: `${r.ratio.left_ratio * 100}%`,
                      top: `${r.ratio.top_ratio * 100}%`,
                      width: `${r.ratio.width_ratio * 100}%`,
                      height: `${r.ratio.height_ratio * 100}%`,
                      boxSizing: 'border-box',
                      border: `2px solid ${result ? (result.success ? colors.success : colors.error) : isSelected ? colors.primary : colors.border}`,
                      background: isSelected ? tint(colors.info, 12) : 'rgba(0,0,0,0.04)' /* @theme-fixed: 未选中项极淡底 */,
                      color: colors.text,
                      fontSize: 10,
                      lineHeight: 1.2,
                      padding: 0,
                      overflow: 'hidden',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span
                      style={{
                        display: 'block',
                        maxWidth: '100%',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        background: 'rgba(255,255,255,0.82)', /* @theme-fixed: 磨砂玻璃底（图片上浮层，固定白半透明） */
                        padding: '0 2px',
                      }}
                    >
                      {result ? formatDisplayText(result) : r.name}
                    </span>
                  </button>
                );
              })}
            </div>
            <div style={{ ...typography.caption, color: colors.textSecondary, wordBreak: 'break-all' }}>
              {t('win_assistant_capture_meta', {
                title: lastCapture.title,
                width: lastCapture.width,
                height: lastCapture.height,
              })}{' '}
              · {lastCapture.path}
            </div>
          </div>
        ) : (
          <span data-testid="scan_icon" style={{ display: 'flex', opacity: 0.6 }}>
            <ImageIcon size={72} />
          </span>
        )}

        {/* J1 识别链路：档位 + 场景 + 区域勾选 + 识别按钮 + 结果 */}
        {lastCapture && (
          <div
            data-testid="scan_recognition_panel"
            style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, width: '100%', maxWidth: 640 }}
          >
            {/* 标定档位选择 + 加载状态 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, color: colors.text }}>{t('win_scan_profile_label')}</span>
              <select
                data-testid="scan_profile_select"
                value={profileFile}
                onChange={(e) => void onManualProfile(e.target.value)}
                style={{
                  padding: '6px 10px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 13,
                }}
              >
                {!profileFile && <option value="">{t('win_scan_profile_auto')}</option>}
                {CALIB_FILES.map((f) => (
                  <option key={f.file} value={f.file}>
                    {f.family}（{f.w}×{f.h}）
                  </option>
                ))}
                {profileFile && !CALIB_FILES.some((f) => f.file === profileFile) && (
                  <option value={profileFile}>{profileFile}</option>
                )}
              </select>
              {loadMsg && (
                <span data-testid="scan_load_msg" style={{ ...typography.caption, color: colors.textSecondary }}>
                  {loadMsg}
                </span>
              )}
            </div>

            {/* W34/6F-5 调试实时卡：自动场景/段位/阶段/区域成功数（对齐 windows_recognition_debug_card 头部） */}
            {lastCapture && (
              <div
                data-testid="scan_debug_card"
                style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}
              >
                {(
                  [
                    {
                      key: 'scene',
                      label: t('win_scan_debug_scene'),
                      value: sceneDetection
                        ? sceneDetection.scene === 'unknown'
                          ? t('win_scan_debug_scene_none')
                          : sceneDetection.scene === 'vs_intro'
                            ? 'vs_intro' // 批1 VS 鉴别命中（debug 卡直显内部场景名便于排查）
                            : `${SCENE_LABELS[sceneDetection.scene]} ${Math.round(sceneDetection.confidence * 100)}%`
                        : t('win_scan_debug_scene_none'),
                      title: sceneDetection?.note,
                    },
                    {
                      key: 'tier',
                      label: t('win_scan_debug_tier'),
                      value: (() => {
                        if (!lineupRosters) return t('win_scan_tier_unknown');
                        const myHit = lineupRosters.my.some(Boolean);
                        const enemyHit = lineupRosters.enemy.some(Boolean);
                        if (myHit && !enemyHit) return t('win_scan_tier_master_below');
                        if (myHit && enemyHit) return t('win_scan_tier_master_above');
                        return t('win_scan_tier_unknown');
                      })(),
                    },
                    {
                      key: 'phase',
                      label: t('win_scan_debug_phase'),
                      value: recognizing
                        ? t('win_scan_debug_phase_recognizing')
                        : results.length > 0
                          ? t('win_scan_debug_phase_done')
                          : t('win_scan_debug_phase_idle'),
                    },
                    {
                      key: 'success',
                      label: t('win_scan_debug_success'),
                      value: `${results.filter((r) => r.success).length}/${results.length}`,
                    },
                    {
                      key: 'auto',
                      label: t('win_assistant_auto_state'),
                      value: autoState.running
                        ? `${t('win_assistant_auto_state_on')}（${t('win_assistant_auto_phase', { phase: autoState.phase })}）`
                        : t('win_assistant_auto_state_off'),
                      title: t('win_assistant_auto_toggle'),
                    },
                  ] as Array<{ key: string; label: string; value: string; title?: string }>
                ).map((chip) => (
                  <span
                    key={chip.key}
                    title={chip.title}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '4px 10px',
                      borderRadius: borderRadius.round,
                      border: `1px solid ${colors.border}`,
                      background: colors.surface,
                      fontSize: 12,
                      color: colors.textSecondary,
                    }}
                  >
                    <span style={{ color: colors.textTertiary }}>{chip.label}</span>
                    {chip.value}
                  </span>
                ))}
                <button
                  data-testid="scan_scene_auto_btn"
                  onClick={() => void runSceneDetection()}
                  disabled={autoDetecting || !regionConfig || !isTauri()}
                  title={t('win_scan_debug_scene_hint')}
                  style={{ ...chipBtnStyle, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <Wand2 size={12} />
                  {autoDetecting ? t('win_scan_debug_scene_detecting') : t('win_scan_debug_scene_auto')}
                </button>
                <button
                  data-testid="scan_auto_toggle_btn"
                  onClick={() => void toggleAssistantAutoLoop()}
                  disabled={!isTauri()}
                  title={t('win_assistant_auto_toggle')}
                  style={{
                    ...chipBtnStyle,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    ...(autoState.running
                      ? { background: colors.primary, color: colors.onPrimary, borderColor: colors.primary }
                      : {}),
                  }}
                >
                  {autoState.running ? t('win_assistant_auto_state_on') : t('win_assistant_auto_toggle')}
                </button>
              </div>
            )}

            {/* 场景页签 */}
            {scenes.length > 0 && (
              <div style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap' }}>
                {scenes.map((s) => (
                  <button
                    key={s}
                    data-testid={`scan_scene_tab_${s}`}
                    onClick={() => regionConfig && switchScene(s, regionConfig)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: borderRadius.round,
                      border: `1px solid ${scene === s ? colors.primary : colors.border}`,
                      background: scene === s ? colors.primary : colors.surface,
                      color: scene === s ? colors.onPrimary : colors.text,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {SCENE_LABELS[s]}
                  </button>
                ))}
                <span style={{ flex: 1 }} />
                <button
                  data-testid="scan_select_all"
                  onClick={() => setSelected(new Set(sceneDefinitions.map((r) => r.id)))}
                  style={{ ...chipBtnStyle }}
                >
                  {t('win_scan_select_all')}
                </button>
                <button data-testid="scan_select_none" onClick={() => setSelected(new Set())} style={{ ...chipBtnStyle }}>
                  {t('win_scan_select_none')}
                </button>
              </div>
            )}

            {/* 区域勾选 chips（与预览叠加框联动） */}
            {sceneDefinitions.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                {sceneDefinitions.map((r) => {
                  const isSelected = selected.has(r.id);
                  return (
                    <button
                      key={r.id}
                      data-testid={`scan_region_chip_${r.id}`}
                      onClick={() =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (next.has(r.id)) next.delete(r.id);
                          else next.add(r.id);
                          return next;
                        })
                      }
                      style={{
                        padding: '4px 10px',
                        borderRadius: borderRadius.round,
                        border: `1px solid ${isSelected ? colors.primary : colors.border}`,
                        background: isSelected ? tint(colors.info, 14) : colors.surface,
                        color: colors.text,
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      {r.name}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 识别动作 + 进度 */}
            <div style={{ display: 'flex', gap: spacing.md, justifyContent: 'center', alignItems: 'center' }}>
              <button
                data-testid="scan_recognize_btn"
                onClick={() => void runRecognize()}
                disabled={recognizing || selected.size === 0 || !isTauri()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '10px 28px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: recognizing || selected.size === 0 || !isTauri() ? colors.surfaceSecondaryStrong : colors.primary,
                  color: recognizing || selected.size === 0 || !isTauri() ? colors.textTertiary : colors.onPrimary,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: recognizing ? 'wait' : 'pointer',
                }}
              >
                {recognizing
                  ? t('win_scan_recognizing', { done: recognizeProgress.done, total: recognizeProgress.total })
                  : t('win_scan_recognize')}
              </button>
            </div>

            {headWarn && (
              <div style={{ ...typography.caption, color: colors.textSecondary }}>{headWarn}</div>
            )}

            {/* 结果列表 */}
            {results.length > 0 && (
              <div
                data-testid="scan_result_list"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  maxHeight: 220,
                  overflowY: 'auto',
                  textAlign: 'left',
                  padding: spacing.sm,
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                }}
              >
                {results.map((r) => (
                  <div key={r.regionId} style={{ display: 'flex', gap: 8, fontSize: 12, alignItems: 'baseline' }}>
                    <span style={{ color: colors.textSecondary, flexShrink: 0, width: 132, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.regionName}
                    </span>
                    <span style={{ color: r.success ? colors.success : colors.error, wordBreak: 'break-all' }}>
                      {formatDisplayText(r)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* W34/6F-1 战场链备注（skipped/failed 语义可见；success 时显示结果卡） */}
            {(scene === 'battle' || scene === 'battle_7skills') && fieldNote && (
              <div data-testid="scan_field_note" style={{ ...typography.caption, color: colors.textSecondary }}>
                {fieldNote}
              </div>
            )}

            {/* 8B-1 横幅事件→镜像推进状态（advanced/waiting/degraded 人读备注） */}
            {(scene === 'battle' || scene === 'battle_7skills') && bannerNote && (
              <div data-testid="scan_banner_note" style={{ ...typography.caption, color: colors.textSecondary }}>
                {bannerNote}
              </div>
            )}

            {/* W34/6F-1 战场识别结果卡：场上精灵/HP/技能+伤害 + 推送浮窗镜像 */}
            {fieldResult && (
              <div
                data-testid="scan_field_card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  textAlign: 'left',
                  padding: spacing.sm,
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
                  {t('win_scan_field_active', {
                    my: fieldResult.myActiveIdx != null
                      ? t('win_scan_field_roster_slot', { num: fieldResult.myActiveIdx + 1 })
                      : fieldResult.myPetName ?? '—',
                    enemy: fieldResult.enemyPetName
                      ? fieldResult.enemyActiveIdx != null
                        ? `${fieldResult.enemyPetName}（${t('win_scan_field_roster_slot', { num: fieldResult.enemyActiveIdx + 1 })}）`
                        : fieldResult.enemyPetName
                      : '—',
                  })}
                </div>
                <div style={{ fontSize: 12, color: colors.textSecondary }}>
                  {/* 血量语义不对称：我方绝对值（myHp）/ 敌方百分比（enemyHpPercent），见标定档 */}
                  {t('win_scan_field_hp', {
                    my: fieldResult.myHp ?? '—',
                    enemy: fieldResult.enemyHpPercent ?? '—',
                  })}
                </div>
                {fieldResult.mySkillNames.length > 0 && (
                  <div style={{ fontSize: 12, color: colors.textSecondary, wordBreak: 'break-all' }}>
                    {t('win_scan_field_skills', {
                      skills: fieldResult.mySkillNames
                        .map((name, i) => {
                          const dmg = fieldResult.mySkillDamages[name];
                          return `${t('win_scan_field_skill_slot', { num: i + 1 })}：${name}${dmg != null ? `（${dmg}）` : ''}`;
                        })
                        .join('，'),
                    })}
                  </div>
                )}
                {/* 8B-4 敌方配置自动匹配卡（L1 整队/L2 单精灵/G5 兜底） */}
                {enemyMatching && (
                  <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('win_scan_enemy_matching')}</div>
                )}
                {!enemyMatching && enemyConfigs !== null && (
                  <div data-testid="scan_enemy_match_card" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>
                      {t('win_scan_enemy_match_title')}
                    </div>
                    {enemyConfigs.length === 0 ? (
                      <div style={{ fontSize: 12, color: colors.textTertiary }}>
                        {t('win_scan_enemy_match_empty')}
                      </div>
                    ) : (
                      enemyConfigs.map((cfg, i) => (
                        <div key={`enemy_cfg_${i}`} style={{ fontSize: 12, color: colors.textSecondary, wordBreak: 'break-all' }}>
                          {t('win_scan_enemy_match_entry', {
                            name: cfg.name,
                            detail: `${cfg.natureName ? `${cfg.natureName}·` : ''}${cfg.skillNames.length > 0 ? cfg.skillNames.join('/') : '—'}`,
                            source: t(
                              cfg.source === 'l1_team'
                                ? 'win_scan_enemy_match_src_l1'
                                : cfg.source === 'l2_pet'
                                  ? 'win_scan_enemy_match_src_l2'
                                  : 'win_scan_enemy_match_src_fallback',
                            ),
                          })}
                        </div>
                      ))
                    )}
                  </div>
                )}
                <button
                  data-testid="scan_field_push"
                  onClick={() => void pushFieldToOverlay()}
                  disabled={!isTauri()}
                  style={{ ...chipBtnStyle, display: 'inline-flex', alignItems: 'center', gap: 4, alignSelf: 'flex-start' }}
                >
                  <Send size={12} />
                  {t('win_scan_field_push')}
                </button>
              </div>
            )}

            {/* W34/6F-3 建队出口：首发识别 → 逐槽确认 → TeamScanHandoff → /teams/new 预填 */}
            {scene === 'lineup_selection' && lineupRosters && (
              <div
                data-testid="scan_team_export"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  textAlign: 'left',
                  padding: spacing.sm,
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
                  {t('win_scan_export_title')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {lineupRosters.my.map((name, i) => {
                    const isRandom = lineupRosters.myRandom?.[i] === true;
                    return (
                      <label
                        key={`export_slot_${i}`}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          checked={slotChecked[i] ?? false}
                          onChange={() =>
                            setSlotChecked((prev) => {
                              const next = [...prev];
                              next[i] = !next[i];
                              return next;
                            })
                          }
                        />
                        <span style={{ color: colors.textTertiary, width: 14 }}>{i + 1}</span>
                        <span
                          data-testid={`scan_export_slot_name_${i}`}
                          style={{
                            color: isRandom ? colors.primary : name ? colors.text : colors.textTertiary,
                            flex: 1,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {isRandom
                            ? t('win_scan_export_toggle_random')
                            : (name ?? t('win_scan_export_slot_empty'))}
                        </span>
                        {/* Z-8（M0 0-8）手动「置为随机」：写探针同字段 myRandom（单源，不另造状态），
                            纠正帧随槽上报 is_random；随机槽不参与建队导入（见 confirmImportTeam）。
                            保留识别名不清空 → 再点一次可逆恢复。 */}
                        <button
                          type="button"
                          data-testid={`scan_export_random_${i}`}
                          title={t('win_scan_export_toggle_random')}
                          onClick={(e) => {
                            // label 内点击会转发给 checkbox，先阻断默认行为
                            e.preventDefault();
                            setLineupRosters((prev) => {
                              if (!prev) return prev;
                              const next = [...(prev.myRandom ?? Array.from({ length: 6 }, () => false))];
                              next[i] = !next[i];
                              return { ...prev, myRandom: next };
                            });
                          }}
                          style={{
                            padding: '2px 8px',
                            borderRadius: borderRadius.round,
                            border: 'none',
                            background: isRandom ? colors.primary : colors.surfaceSecondaryStrong,
                            color: isRandom ? colors.onPrimary : colors.textTertiary,
                            fontSize: 11,
                            cursor: 'pointer',
                          }}
                        >
                          {t('win_scan_export_toggle_random')}
                        </button>
                      </label>
                    );
                  })}
                </div>
                <div style={{ ...typography.caption, color: colors.textTertiary }}>
                  {t('win_scan_export_hint')}
                </div>
                <button
                  data-testid="scan_export_confirm"
                  onClick={() => void confirmImportTeam()}
                  disabled={exporting || !isTauri() || !lineupRosters.my.some((n, i) => n && slotChecked[i])}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 20px',
                    borderRadius: borderRadius.round,
                    border: 'none',
                    background: exporting || !lineupRosters.my.some((n, i) => n && slotChecked[i]) ? colors.surfaceSecondaryStrong : colors.primary,
                    color: exporting || !lineupRosters.my.some((n, i) => n && slotChecked[i]) ? colors.textTertiary : colors.onPrimary,
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: exporting ? 'wait' : 'pointer',
                    alignSelf: 'flex-start',
                  }}
                >
                  {t('win_scan_export_confirm')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* OCR 链路说明（J1 已接通：语义与能力边界） */}
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, maxWidth: 460 }}>
          {t('win_scan_ocr_note')}
        </div>

        {/* 返回引导页（2026-09-16 入口改口：原指向已移除的 /assistant 工具条页） */}
        <Link to="/assistant/onboarding" style={{ fontSize: 13, color: colors.primary, textDecoration: 'none' }}>
          {t('win_assistant_back_to_assistant')}
        </Link>
      </div>
    </HarmonyCard>
  );
}

/** 场景工具条小按钮公共样式（全选/清空） */
const chipBtnStyle: CSSProperties = {
  padding: '6px 12px',
  borderRadius: borderRadius.round,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 12,
  cursor: 'pointer',
};

/** /assistant/scan 桌面路由组件 */
export default function DesktopAssistantScanPage() {
  const { t } = useTranslation();
  return (
    <ToastProvider>
      <div style={{ padding: spacing.xl }}>
        <h1
          data-testid="scan_title"
          style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}
        >
          {t('battle_scan_title')}
        </h1>
        <ScanBody />
      </div>
    </ToastProvider>
  );
}
