/**
 * 横幅高频监听通道（批1 · L-15 根治，2026-09-22）。
 *
 * 为什么存在：横幅寿命 0.几~1s，主轮询 4s/帧（哨兵 200ms 只做 dHash 不 OCR）必然漏采
 * （缺口台账 L-15：本局横幅事件累计=1 ⇒ 回合推进/对局动态/军师逐回合全断）。本通道在
 * 对局中以 **200ms**（2026-11-04 由 800ms 收紧）独立定时器**只抓横幅区域**
 * （capture_window → 4 个横幅 rect 的 ocr_region → battleBannerParser），事件投回 poller 的
 * 既有 pendingTurnEvents 路径（feedBannerEvents），复用 BannerTurnDriver 的事件级去重
 * （consumedEventRaw）与 meaningful 过滤——与主轮询双通道并存，同一事件 raw 只消费一次。
 *
 * 采样率依据（2026-11-04 用户裁定）：横幅技能名**逐字显现**，800ms 档每显示期只撞到 1~2 帧
 * 且常落在动画前段 ⇒ 实机 834 条「使出了」样本里技能名主体普遍只剩 0~2 字。用户口径
 * 「重复帧可后处理删除，遗漏帧无法补救」⇒ 取 200ms 档优先保覆盖；重复帧由 `lastRaw*`
 * 去重 + `BannerVoteWindow`（2500ms 窗）收敛，不额外产生事件。
 *
 * 降频保护：WGC 抓帧耗时历史波动 1.9~7s；单轮耗时 > 900ms（**绝对阈值，与采样间隔解耦**）
 * 连续 3 次 ⇒ 通道降频至 400ms 并留痕（防通道自身叠加拖慢主链）。
 *
 * 依赖注入（防循环导入）：本模块不 import poller——isActive/getScene/getRegions/
 * getRosters/feed 全部由 poller 注入（BannerWatchDeps）；模块自身只持定时器与降频态。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  assistantBannerPulse,
  captureTargetWindow,
  captureWindowRegions,
  diagLog,
  EV_FRAME_CHANGED,
  EV_VISION_KICK,
  getTargetProcessName,
  isTauri,
  isVisionCaptureEnabled,
  visionWatchStart,
  visionWatchStop,
  type BannerPulseResult,
  type RegionCapture,
  type WindowCapture,
} from './assistantCapture';
import {
  parseBannerText,
  isBannerText,
  type BannerEvent,
  type BannerPetRef,
  type BannerSide,
} from './battleBannerParser';
import {
  prefixOf,
  rosterToPetRefs,
  type BattleFieldScene,
} from './battleFieldRecognition';
import { parseOcrText, regionAbsRect } from './recognitionPreview';
// F-45③：横幅文本喂协议×视觉仲裁层（视觉 OCR 无误时为真值——用户口径 2026-10-07）。
// ADR-099：同源再取协议技能闭集（use_skill 技能段最近邻收敛的候选注入）。
import { noteBannerCastText, getBannerSkillCandidates } from './protocolTruthFeed';
// ADR-098：横幅 OCR 原文快照进视觉识别流（gate='raw'——含未成事件/未过解析门的片段，
// 对账要看 OCR 原样输出了什么；成事件后的记录由 poller feedBannerEvents 统一补）。
import { noteBannerOcr } from './assistantVisionTrace';
// ★ 2026-11-14：画面→面板对拍（同一脉冲流消费；ROI 由本模块并入订阅）。
import { buildVisionCheckItems, consumeVisionCheckPulse, isVisionCheckWindowOpen } from './visionCrossCheck';
// ADR-100 收尾批：同显示期多帧读数字符级多数表决（消「召晚了/召映了」类随机形近错字；
// 横幅消失清票窗，新显示期重新起票）。
import { BannerVoteWindow } from './bannerVote';
import type { RegionDefinition } from './regionCalibration';

/** 多帧投票器（模块级：watcher 脉冲与旧链共用；跨显示期自动过期 + 空读清空）。 */
const bannerVotes = new BannerVoteWindow();

/**
 * 默认采样档（2026-11-04 用户口径：**200ms**）。
 *
 * 依据：横幅寿命 0.几~1s，且技能名是**逐字显现**（打字机）——实机 834 条含「使出了」的
 * 横幅样本里，技能名主体普遍只剩 0~2 字（`食4`/`有3`/`会13飞`），根因是 800ms 档每显示期
 * 只撞到 1~2 帧且常落在动画前段。用户裁定「重复帧可以后处理删除，遗漏的帧无法补救，
 * 优先保证不丢数据」⇒ 提到 200ms（200×12 ≈ 2.4s，覆盖 `bannerVote.VOTE_WINDOW_MS=2500`
 * 的投票窗）。重复帧由 `lastRaw*` 去重与 `BannerVoteWindow` 收敛，不产生额外日志/事件。
 */
export const BANNER_WATCH_INTERVAL_MS = 200;
/**
 * 抓帧超时降频档（WGC 单轮 > 阈值连续 SLOW_CAPTURE_LIMIT 次 ⇒ 降频留痕）。
 *
 * **不得**用 `BANNER_WATCH_INTERVAL_MS` 当阈值：抓帧+OCR 本身 100~400ms，间隔降到 200ms 后
 * 该判据会恒真 ⇒ 立刻连续降频，等于把采样率又打回 400ms（且日志刷屏）。
 * 故阈值取「主观可感卡顿」的绝对档 900ms（≈ 旧 800 档，语义不变）。
 */
export const BANNER_WATCH_SLOW_INTERVAL_MS = 400;
/** 触发降频的「单轮耗时」阈值（绝对毫秒，与采样间隔解耦）。 */
export const BANNER_WATCH_SLOW_CAPTURE_MS = 900;
/** 触发降频的连续慢帧次数（单次波动不计，防偶发抖动）。 */
const SLOW_CAPTURE_LIMIT = 3;

/** poller 注入面（横幅通道运行态 + 事件回流；见文件头「依赖注入」）。 */
export interface BannerWatchDeps {
  /** 是否对局中（poller running && session.inBattle；false 时本轮空转跳过）。 */
  isActive(): boolean;
  /** 最近战斗场景（battle / battle_7skills；null = 尚无战斗帧，本轮跳过）。 */
  getScene(): BattleFieldScene | null;
  /** 标定区域（poller ensureRegions 单源，含热更失效重载）。 */
  getRegions(natW: number, natH: number): Promise<RegionDefinition[]>;
  /** 双方 roster 名单（横幅反查精灵用；可能为空数组 = 反查降级）。 */
  getRosters(): { my: string[]; enemy: string[] };
  /** 事件回流（poller feedBannerEvents：meaningful 过滤 + pendingTurnEvents + 推进）。 */
  feed(events: BannerEvent[]): void;
}

let watchTimer: ReturnType<typeof setTimeout> | null = null;
let tickInFlight = false;
let currentDeps: BannerWatchDeps | null = null;
/** ADR-437：纯协议模式日志一次性（poller 每帧 ensure 本通道，不能每帧刷）。 */
let visionOffLogged = false;
/** 当前档位间隔（默认 800；降频后 1200，新对局重启时复位）。 */
let intervalMs = BANNER_WATCH_INTERVAL_MS;
let slowCaptureStreak = 0;
/** 累计投喂事件数（观测口径：与主轮询横幅事件数比对 = 通道增益）。 */
let fedEventsTotal = 0;
/** 上次留痕的横幅原始文本（去重用，批2 v3；批 10 增力竭通知原文）。 */
let lastRawAlly = '';
let lastRawEnemy = '';
let lastRawFainted = '';

// ── ADR-084 视觉脉冲状态 ──
/** 各横幅 ROI 上次 dHash（id → hash）：命令版 prevHashes 入参 + watcher 事件回填，
 *  两个触发源共享同一基线（避免命令轮与 watcher 轮对同一内容重复 OCR）。 */
const lastHashes = new Map<string, number>();
/** watcher 当前订阅指纹（rect 集序列化；变化才重订，幂等——battle/battle_7skills 切换时
 *  技能横幅 rect 前缀变化，fainted_notice 恒定）。 */
let watchKey = '';
/** watcher 订阅的 items 快照（EV_FRAME_CHANGED 事件的 id→side 映射用）。 */
let watchItems: PulseItem[] = [];
/** 帧尺寸基准（ensureRegions 档位选择用；pulse 返回实际尺寸后校准，默认 1920x1200
 *  与旧链「无帧回退」口径一致）。 */
let lastFrameW = 1920;
let lastFrameH = 1200;
/** [perf] 脉冲观测计数（ADR-084 实机验收：命令轮 / watcher 事件各自的量与耗时）。 */
let pulseCmdCount = 0;
let pulseWatcherCount = 0;

/** 启动/重启通道（幂等；deps 每次注入最新引用——poller 每帧 ensure）。
 *  非 Tauri 环境（纯浏览器 dev / node 冒烟）不挂定时器（capture_window 本就不可用，
 *  且残留定时器会拖住 node 冒烟进程退出）。 */
export function startBannerWatch(deps: BannerWatchDeps): void {
  // ADR-437：纯协议模式不启动横幅通道（否则每轮脉冲都被 Rust 闸拒，纯刷错误日志）。
  // 一次会话只留一条日志（poller 每帧 ensure，不能每帧刷）。
  if (!isVisionCaptureEnabled()) {
    if (!visionOffLogged) {
      visionOffLogged = true;
      diagLog('banner', '横幅监听未启动：画面识别已关闭（纯协议模式）');
    }
    return;
  }
  visionOffLogged = false;
  const restart = currentDeps === null;
  currentDeps = deps;
  if (restart) {
    intervalMs = BANNER_WATCH_INTERVAL_MS;
    slowCaptureStreak = 0;
    fedEventsTotal = 0;
    lastRawAlly = '';
    lastRawEnemy = '';
    lastRawFainted = '';
    lastHashes.clear();
    watchKey = '';
    watchItems = [];
    lastFrameW = 1920;
    lastFrameH = 1200;
    if (!isTauri()) return;
    diagLog('banner', `横幅监听通道启动：${BANNER_WATCH_INTERVAL_MS}ms 兜底档 + 脉冲事件驱动（ADR-084）`);
    bindPulseEvents();
    schedule(BANNER_WATCH_INTERVAL_MS);
  }
}

/** 停止通道并清态（poller 停止/结算/重置时调用；幂等）。 */
export function stopBannerWatch(): void {
  if (watchTimer !== null) {
    clearTimeout(watchTimer);
    watchTimer = null;
  }
  if (currentDeps !== null) {
    diagLog(
      'banner',
      `横幅监听通道停止：累计投喂事件 ${fedEventsTotal} 条（脉冲命令 ${pulseCmdCount} 轮 / watcher 事件 ${pulseWatcherCount} 次，档位 ${intervalMs}ms）`,
    );
  }
  currentDeps = null;
  tickInFlight = false;
  watchKey = '';
  watchItems = [];
  lastHashes.clear();
  void visionWatchStop();
}

function schedule(delayMs: number): void {
  if (currentDeps === null) return;
  if (watchTimer !== null) clearTimeout(watchTimer);
  watchTimer = setTimeout(() => {
    watchTimer = null;
    void tick();
  }, delayMs);
}

/** 单轮：脉冲命令（差分+变化区域内存 OCR，ADR-084 主路径）→ 失败回退旧区域小图/全帧链
 *  → 解析 → 投喂。任何失败不抛错（下轮重试）。 */
async function tick(): Promise<void> {
  const deps = currentDeps;
  if (deps === null) return; // 已停止
  // ADR-437：运行中关闭画面识别 → 整条通道停止（含 Rust watcher 退订）。
  if (!isVisionCaptureEnabled()) {
    diagLog('banner', '横幅监听停止：画面识别已关闭（纯协议模式）');
    stopBannerWatch();
    return;
  }
  if (tickInFlight) {
    schedule(intervalMs); // 上一轮未收敛：让位重排（对齐主轮询防重链语义）
    return;
  }
  if (!isTauri()) {
    stopBannerWatch(); // 环境失能（capture_window 不可用）：整链停，不空转烧定时器
    return;
  }
  if (!deps.isActive() || deps.getScene() === null) {
    schedule(intervalMs); // 非对局中：轻空转（不抓帧不 OCR，通道保持待命）
    return;
  }
  tickInFlight = true;
  try {
    const startedAt = Date.now();
    // ADR-084 主路径：一次 IPC 完成 ROI 直采 + dHash 差分 + 仅变化区域内存 OCR。
    let shot: BannerFeedShot | null = null;
    let perf = '';
    try {
      const items = await buildPulseItems(deps);
      if (items !== null && items.length > 0) {
        const pulseScene = deps.getScene() ?? undefined;
        const pulse = await assistantBannerPulse(
          getTargetProcessName(),
          items.map((it) => ({ id: it.id, ...it.rect })),
          items.map((it) => lastHashes.get(it.id) ?? null),
          pulseScene,
        );
        if (pulse.width > 0 && pulse.height > 0) {
          lastFrameW = pulse.width;
          lastFrameH = pulse.height;
        }
        void updateWatchSubscription(items, pulseScene); // 幂等重订（场景切换 rect 变化时）
        const out = consumePulseResult(pulse, items, deps);
        pulseCmdCount += 1;
        perf = ` [perf-pulse cmd#${pulseCmdCount} took=${pulse.tookMs}ms frame=${pulse.frameMs}ms ocr=${pulse.ocrMs}ms]`;
        shot = out;
      }
    } catch {
      shot = null; // 脉冲命令不可用/失败 → 回退旧链（下轮再试主路径）
    }
    const captureMs = Date.now() - startedAt;
    if (shot === null) {
      // 旧链兜底：区域小图（批4）→ 不可用才回退全帧。
      let legacy = await ocrBannerRegions(null, deps);
      if (!legacy.viaRegions) {
        const cap: WindowCapture = await captureTargetWindow(getTargetProcessName(), {
          includeDataUrl: false,
        });
        legacy = await ocrBannerRegions(cap, deps);
      }
      shot = legacy;
    }
    // 降频保护：单轮（含 OCR 前）超「绝对阈值」900ms，连续 SLOW_CAPTURE_LIMIT 次 ⇒ 降频一档留痕。
    // 阈值与采样间隔解耦（2026-11-04）：200ms 档下若仍用 interval 当阈值，抓帧本身就会触发恒真降频。
    if (captureMs > BANNER_WATCH_SLOW_CAPTURE_MS) {
      slowCaptureStreak += 1;
      if (slowCaptureStreak >= SLOW_CAPTURE_LIMIT && intervalMs !== BANNER_WATCH_SLOW_INTERVAL_MS) {
        intervalMs = BANNER_WATCH_SLOW_INTERVAL_MS;
        diagLog(
          'banner',
          `横幅监听通道降频：单轮连续 ${slowCaptureStreak} 轮 >${BANNER_WATCH_SLOW_CAPTURE_MS}ms（最新 ${captureMs}ms）→ ${BANNER_WATCH_SLOW_INTERVAL_MS}ms 档（WGC 波动，防通道叠加拖慢主链）`,
        );
      }
    } else {
      slowCaptureStreak = 0;
    }
    const { events, rawAlly, rawEnemy, rawFainted } = shot;
    // 批2 v3 原始文本留痕（去重）：无论是否解析出事件，横幅区 OCR 原文变化即落一行——
    // 「采到残帧（原文为空/半截）」vs「解析器丢」vs「区域 OCR 质量差」从此可分。
    if (rawAlly !== lastRawAlly || rawEnemy !== lastRawEnemy || rawFainted !== lastRawFainted) {
      lastRawAlly = rawAlly;
      lastRawEnemy = rawEnemy;
      lastRawFainted = rawFainted;
      const trunc = (s: string): string => (s.length > 40 ? `${s.slice(0, 40)}…` : s);
      diagLog(
        'banner',
        `横幅原始OCR 变化：ally="${trunc(rawAlly)}" enemy="${trunc(rawEnemy)}" 力竭="${trunc(rawFainted)}"（本轮 ${captureMs}ms${perf}）`,
      );
    }
    if (events.length > 0) {
      fedEventsTotal += events.length;
      diagLog('banner', `横幅监听通道：事件 ${events.length} 条（累计 ${fedEventsTotal}，本轮 ${captureMs}ms${perf}）`);
      deps.feed(events);
    }
  } catch {
    // 抓帧/OCR 失败静默：下一轮重试（主轮询仍在跑，通道缺席不阻断对局链）。
  } finally {
    tickInFlight = false;
    schedule(intervalMs);
  }
}

// ── ADR-084 视觉脉冲消费段 ─────────────────────────────────────────────────────

/** 统一投喂口径（旧链 ocrBannerRegions 与脉冲链 consumePulseResult 的共同产出）。 */
interface BannerFeedShot {
  events: BannerEvent[];
  rawAlly: string;
  rawEnemy: string;
  rawFainted: string;
}

/** 脉冲项：id + 侧别 + 客户区比例 rect（命令入参与 watcher 订阅共用同一构造）。 */
interface PulseItem {
  id: string;
  side: BannerSide;
  isFainted: boolean;
  rect: { left: number; top: number; width: number; height: number };
}

/** 当前场景的 3 个横幅区域 id（battle/battle_7skills 前缀由场景决定；fainted 恒定）。
 *  从 ocrBannerRegions 抽出共用（ADR-084：脉冲链与旧链的 id 集永远同源）。 */
function bannerRegionIds(scene: BattleFieldScene): Array<{ side: BannerSide; id: string }> {
  const p = prefixOf(scene);
  return [
    { side: 'my', id: `${p.ally}skill_banner` },
    { side: 'enemy', id: `${p.enemy}skill_banner` },
    // 批 10：居中力竭通知（无场景前缀；side 由解析器 roster 反查覆盖，此处占位 my）
    { side: 'my', id: 'fainted_notice' },
  ];
}

/** 构造本轮脉冲项（标定区域 → 比例 rect）；无有效区域返回 null（走旧链兜底）。 */
async function buildPulseItems(deps: BannerWatchDeps): Promise<PulseItem[] | null> {
  const scene = deps.getScene();
  if (scene === null) return null;
  const regions = await deps.getRegions(lastFrameW, lastFrameH);
  const out: PulseItem[] = [];
  for (const { side, id } of bannerRegionIds(scene)) {
    const region = regions.find((r) => r.id === id);
    if (!region || region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) continue;
    out.push({
      id,
      side,
      isFainted: id === 'fainted_notice',
      rect: {
        left: region.ratio.left_ratio,
        top: region.ratio.top_ratio,
        width: region.ratio.width_ratio,
        height: region.ratio.height_ratio,
      },
    });
  }
  // ★ 2026-11-14：把**画面→面板对拍**的 ROI 并入同一订阅（同一 120ms 脉冲流）。
  // 为什么不另起 poller：assistantBannerPulse 与横幅共用同一 OCR 引擎锁，另起轮询会
  // 抢锁 ⇒ 横幅漏采 ⇒ 回合动态变差（用户当前主诉）。并入后零额外截帧、零锁竞争。
  // ROI 来源 = **游戏自己的区域表**（用户口径：参考游戏绘制规则、像 HUD 那样免标定）：
  // 直接用本次已取的 `regions`（loadCaptureRegions 按原生分辨率解析的 *_ratio），
  // 名条=ally/enemy_pet_name、技能槽=skill_N_name、横幅=ally/enemy_skill_banner。
  // 这些 ROI 的文本**不进横幅解析**（consumePulseResult 会按 `vc_` 前缀跳过）。
  // ★性能护栏（2026-11-14）：对拍 ROI（名条2+技能槽4~7+横幅2）只在**对拍窗开启的
  // 那 6 秒**并入订阅——否则 watcher 每 120ms 要多差分十余个区域，可能压满节拍、
  // 反而拖慢横幅主链路。窗外恢复 3 ROI 订阅。
  const maxSkills = scene === 'battle_7skills' ? 7 : 4;
  const vcItems = isVisionCheckWindowOpen()
    ? buildVisionCheckItems(regions, prefixOf(scene), maxSkills)
    : [];
  for (const it of vcItems) {
    if (out.some((x) => x.id === it.id)) continue;
    if (!(it.rect.width > 0) || !(it.rect.height > 0)) continue;
    out.push({ id: it.id, side: 'my', isFainted: false, rect: it.rect });
  }
  return out;
}

/** 脉冲结果 → 统一投喂口径（语义判定全在本侧：isBannerText 门控 + parseBannerText +
 *  roster 反查；Rust 只回时机与原文——F4 契约不复制）。text=null 的区域跳过（保持上次）。 */
function consumePulseResult(
  pulse: BannerPulseResult,
  items: PulseItem[],
  deps: BannerWatchDeps,
): BannerFeedShot {
  // hash 回填（命令版 prevHashes 与 watcher 事件共享基线，防两触发源重复 OCR）。
  for (const r of pulse.regions) {
    if (r.hash !== 0) lastHashes.set(r.id, r.hash);
  }
  const rosters = deps.getRosters();
  const myPets: BannerPetRef[] = rosterToPetRefs(rosters.my);
  const enemyPets: BannerPetRef[] = rosterToPetRefs(rosters.enemy);
  const events: BannerEvent[] = [];
  let rawAlly = '';
  let rawEnemy = '';
  let faintedRaw = '';
  for (const r of pulse.regions) {
    const item = items.find((it) => it.id === r.id);
    if (!item || r.text === null) continue;
    // ★ 2026-11-14：对拍 ROI（`vc_` 前缀）**不进横幅解析**——它们的文本是场上精灵名/
    // 技能栏，喂进 parseBannerText/投票会污染横幅证据与 2.5s 多数表决（F-45③ 通道）。
    if (r.id.startsWith('vc_')) continue;
    const text = r.text;
    const voteKey = item.isFainted ? 'fainted' : (item.side as string);
    if (item.isFainted) {
      faintedRaw = text;
    } else if (item.side === 'my') {
      rawAlly = text;
    } else {
      rawEnemy = text;
    }
    // ADR-100 收尾批 · 多帧投票：横幅消失（空读）清票窗；非空读数经同显示期
    // （2.5s 滑窗）字符级多数表决后再进门控/解析——「召晚了/召映了」类随机形近
    // 错字在多帧间互消（实局同条横幅 3 种读法）。原文照旧入 raw* 留痕。
    const voted = text.trim() ? bannerVotes.vote(voteKey, text, Date.now()) : (bannerVotes.clear(voteKey), '');
    if (!voted || !isBannerText(voted)) continue; // S0 白名单门控（与主轮询同源）
    events.push(
      parseBannerText(
        item.side,
        voted,
        item.side === 'my' ? myPets : enemyPets,
        item.side === 'my' ? enemyPets : myPets,
        getBannerSkillCandidates(),
      ),
    );
  }
  return { events, rawAlly, rawEnemy, rawFainted: faintedRaw };
}

/** watcher 订阅幂等重订：rect 集指纹（含场景段——同 rect 换场景也要重订，roi_ 落盘名
 *  的场景段随订阅走）变化才调 vision_watch_start（Rust 侧同样幂等，双重防护）。
 *  失败静默（watcher 缺席时命令轮与 800ms 兜底仍工作）。 */
async function updateWatchSubscription(items: PulseItem[], scene?: string): Promise<void> {
  if (!isTauri()) return;
  const key = `${scene ?? ''}#` + items.map((it) => `${it.id}@${it.rect.left.toFixed(4)},${it.rect.top.toFixed(4)},${it.rect.width.toFixed(4)},${it.rect.height.toFixed(4)}`).join('|');
  if (key === watchKey) return;
  try {
    await visionWatchStart(
      getTargetProcessName(),
      items.map((it) => ({ id: it.id, ...it.rect })),
      scene,
    );
    watchKey = key;
    watchItems = items;
  } catch {
    /* 下轮重试 */
  }
}

/** 脉冲事件绑定（进程内一次；回调动态读 currentDeps，通道停止态自然 no-op）：
 *  - EV_FRAME_CHANGED：watcher 已完成整链（差分+OCR）→ 直接消费，不再抓帧；
 *  - EV_VISION_KICK：协议关键事件到达 → 立即跑一轮 tick（清定时器直插）。 */
let pulseEventsBound = false;
function bindPulseEvents(): void {
  if (pulseEventsBound) return;
  pulseEventsBound = true;
  void listen<BannerPulseResult>(EV_FRAME_CHANGED, (event) => {
    const deps = currentDeps;
    const pulse = event.payload;
    if (!deps || !pulse || !deps.isActive() || deps.getScene() === null) return;
    if (watchItems.length === 0) return; // 尚无订阅映射（不该发生，防御）
    const out = consumePulseResult(pulse, watchItems, deps);
    pulseWatcherCount += 1;
    // ★ 2026-11-14：同一脉冲喂画面→面板对拍（只在探针窗开启时生效；内部全兜底）。
    // 与横幅解析共用这一拍 —— 对拍不再另起轮询（避免抢 OCR 锁导致横幅漏采）。
    try {
      consumeVisionCheckPulse(pulse.regions.map((r) => ({ id: r.id, text: r.text, conf: r.conf })));
    } catch {
      /* 对拍异常不影响横幅主链路 */
    }
    const perf = `[perf-pulse watcher#${pulseWatcherCount} took=${pulse.tookMs}ms frame=${pulse.frameMs}ms ocr=${pulse.ocrMs}ms]`;
    if (out.rawAlly !== lastRawAlly || out.rawEnemy !== lastRawEnemy || out.rawFainted !== lastRawFainted) {
      lastRawAlly = out.rawAlly;
      lastRawEnemy = out.rawEnemy;
      lastRawFainted = out.rawFainted;
      const trunc = (s: string): string => (s.length > 40 ? `${s.slice(0, 40)}…` : s);
      diagLog(
        'banner',
        `横幅原始OCR 变化（watcher）：ally="${trunc(out.rawAlly)}" enemy="${trunc(out.rawEnemy)}" 力竭="${trunc(out.rawFainted)}" ${perf}`,
      );
      // F-45③（2026-10-07 深夜实锤「机幕方舟还是相位移动」）：横幅文本主通道是 watcher
      // 脉冲（ADR-084），此前仲裁层只从战场帧 bannerEvents 喂料 ⇒ 大多数「使出了X」文本
      // 没进仲裁 ⇒ id 映射脏名直达面板。双侧原始文本都喂（提取失败静默）。
      // ADR-276 D1（2026-11-04）：**同时传解析器已对齐的技能名**——`parseBannerText` 已用
      // ADR-099 闭集把残串收敛到候选名（`会13飞`→`试飞`），旧实现只传 raw 原文 ⇒ 收敛成果
      // 白丢（仲裁层再做一次纯后缀匹配必然失配）。
      const alignedSkillOf = (side: BannerSide): string | null => {
        for (let i = out.events.length - 1; i >= 0; i -= 1) {
          const ev = out.events[i];
          if (ev.type === 'use_skill' && ev.side === side && ev.skillName) return ev.skillName;
        }
        return null;
      };
      if (out.rawAlly.includes('使出了')) noteBannerCastText(out.rawAlly, alignedSkillOf('my'), 'my');
      if (out.rawEnemy.includes('使出了')) noteBannerCastText(out.rawEnemy, alignedSkillOf('enemy'), 'enemy');
      // ADR-098：三段原文快照进识别流（未过解析门的也记，供对账看 OCR 原样输出）。
      noteBannerOcr(out.rawAlly, '', 'raw', 'watcher');
      noteBannerOcr(out.rawEnemy, '', 'raw', 'watcher');
      noteBannerOcr(out.rawFainted, '', 'raw', 'watcher');
    }
    if (out.events.length > 0) {
      fedEventsTotal += out.events.length;
      diagLog('banner', `横幅监听通道（watcher）：事件 ${out.events.length} 条（累计 ${fedEventsTotal}）${perf}`);
      deps.feed(out.events);
    }
  });
  void listen<{ reason: string }>(EV_VISION_KICK, () => {
    if (currentDeps === null) return;
    // 立即插一轮（tickInFlight 让位逻辑在 tick 内，上一轮未收敛时本轮自然让位）。
    if (watchTimer !== null) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
    void tick();
  });
}

/** 4 个横幅区域 OCR → 结构化事件 + 原始文本（当前场景前缀；区域缺失/零面积/OCR 失败安全跳过）。
 *
 *  批 10（2026-09-22）：追加班亡居中通知区域 `fainted_notice`（battle 场景标定、
 *  battle_7skills 复用同一定义——居中通知位置与技能栏档位无关）。该区域产出 faint 事件
 *  （力竭句式，battleBannerParser ⑤），归属由主语名 roster 反查（区域本身无侧别）。 */
async function ocrBannerRegions(
  cap: WindowCapture | null,
  deps: BannerWatchDeps,
): Promise<{ events: BannerEvent[]; rawAlly: string; rawEnemy: string; rawFainted: string; viaRegions: boolean }> {
  const scene = deps.getScene();
  if (scene === null) return { events: [], rawAlly: '', rawEnemy: '', rawFainted: '', viaRegions: false };
  const regions = await deps.getRegions(cap?.width ?? 1920, cap?.height ?? 1200);
  const bannerIds = bannerRegionIds(scene);
  const rosters = deps.getRosters();
  const myPets: BannerPetRef[] = rosterToPetRefs(rosters.my);
  const enemyPets: BannerPetRef[] = rosterToPetRefs(rosters.enemy);
  const events: BannerEvent[] = [];
  const rawTexts = new Map<BannerSide, string>();
  /** 批 10：fainted_notice 居中通知原文（与双侧技能横幅原文分开留痕）。 */
  let faintedRaw = '';

  // 批4：先试区域小图通道（比例 rect；失败回退旧全帧路径）。
  // 批 10：crop 键从 side 改 id——fainted_notice 的 side 是解析前占位（居中通知无侧别），
  // 按 side 匹配会与 ally 技能横幅小图互串。
  let crops: Array<{ id: string; region: RegionCapture }> = [];
  if (isTauri()) {
    try {
      const ratioRects = bannerIds
        .map(({ id }) => {
          const region = regions.find((r) => r.id === id);
          if (!region || region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) return null;
          return {
            id,
            left: region.ratio.left_ratio,
            top: region.ratio.top_ratio,
            width: region.ratio.width_ratio,
            height: region.ratio.height_ratio,
            rotation: region.ratio.rotation ?? 0,
          };
        })
        .filter(
          (x): x is { id: string; left: number; top: number; width: number; height: number; rotation: number } =>
            x != null,
        );
      if (ratioRects.length > 0) {
        const shot = await captureWindowRegions(
          getTargetProcessName(),
          ratioRects.map(({ left, top, width, height, rotation }) => ({ left, top, width, height, rotation })),
          // CORR-RECOG-024：横幅 OCR 裁剪 = ①推进回合工作图（大量空帧），
          // purpose='work' 落 regions_work/ 小环形，永不混入②a 训练素材流。
          { ids: ratioRects.map((r) => r.id), scene, purpose: 'work' },
        );
        // 返回顺序与请求一致；按 bannerIds 中命中区域小图顺序对齐。
        let k = 0;
        for (const { id } of bannerIds) {
          const region = regions.find((r) => r.id === id);
          if (!region || region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) continue;
          const crop = shot.regions[k];
          k += 1;
          if (crop) crops.push({ id, region: crop });
        }
      }
    } catch {
      crops = []; // 命令不可用/失败 → 回退
    }
  }

  // 批10续（2026-09-22 用户反馈「操作记录没呈现」）：3 区域 OCR **并行化**（旧串行
  // ~3×150ms；横幅寿命 <1s，串行叠加抓帧占满预算即漏采）。失败区域各自吞错不影响其余。
  const ocrResults = await Promise.all(
    bannerIds.map(async ({ side, id }) => {
      const region = regions.find((r) => r.id === id);
      // 零面积占位（已播种未标定）与主轮询同口径：视同未标定，跳过。
      if (!region || region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) {
        return { side, id, text: null as string | null };
      }
      try {
        const crop = crops.find((c) => c.id === id);
        let text: string;
        if (crop) {
          const raw = await invoke<string>('ocr_region', {
            path: crop.region.path,
            x: 0,
            y: 0,
            width: crop.region.width,
            height: crop.region.height,
          });
          text = parseOcrText(raw).trim();
        } else if (cap?.path) {
          const rect = regionAbsRect(region, cap.width, cap.height);
          const raw = await invoke<string>('ocr_region', {
            path: cap.path,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          });
          text = parseOcrText(raw).trim();
        } else {
          return { side, id, text: null };
        }
        return { side, id, text };
      } catch {
        return { side, id, text: null }; // 单区域 OCR 失败跳过，不影响其余区域
      }
    }),
  );
  for (const { side, id, text } of ocrResults) {
    if (text === null) continue;
    // 批 10：fainted_notice 是居中通知（无侧别区域），原文单独留痕，不占 ally 槽位。
    if (id === 'fainted_notice') {
      faintedRaw = text;
    } else {
      rawTexts.set(side, text);
    }
    // ADR-100 收尾批 · 多帧投票（旧链同款接线，见 consumePulseResult 注释）。
    const voteKey = id === 'fainted_notice' ? 'fainted' : side;
    const voted = text.trim() ? bannerVotes.vote(voteKey, text, Date.now()) : (bannerVotes.clear(voteKey), '');
    if (!voted || !isBannerText(voted)) continue; // S0 白名单门控（与主轮询同源）
    events.push(
      parseBannerText(
        side,
        voted,
        side === 'my' ? myPets : enemyPets,
        side === 'my' ? enemyPets : myPets,
        getBannerSkillCandidates(),
      ),
    );
  }
  return {
    events,
    rawAlly: rawTexts.get('my') ?? '',
    rawEnemy: rawTexts.get('enemy') ?? '',
    rawFainted: faintedRaw ?? '',
    viaRegions: crops.length > 0,
  };
}
