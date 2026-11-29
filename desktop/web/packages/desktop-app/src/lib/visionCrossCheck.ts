/**
 * ★ 画面→面板视觉对拍（2026-11-14）。
 *
 * ## 定位（L1-020 红线）
 *
 * 本模块是**校验器，不是真值源**：OCR 看到的（场上精灵名 / 技能槽文字 / 横幅技能名）
 * 与面板 truth 对拍，差异只落 `reportDiagnostic`（ADR-199 spool）与 diagLog——
 * **禁止写任何 truth 字段 / 簇名表 / 引擎注入**。视觉发现「这里可能不对」并留痕。
 *
 * ## 采样节拍（用户两轮指正定稿）
 *
 * ①「协议到了之后并不是固定的时间呈现技能区域」⇒ 单拍必漏；
 * ②「单个横幅可能只呈现 0.几秒」⇒ 采样间隔必须 < 横幅寿命。
 *
 * 定案：**并入 ADR-084 watcher 的同一条 120ms 脉冲流**（`assistantBannerWatch` 的
 * EV_FRAME_CHANGED），不另起 poller——因为 `assistantBannerPulse` 与横幅共用同一
 * OCR 引擎锁，另起轮询会抢锁 ⇒ 横幅漏采 ⇒ 回合动态变差（不能为自校验伤主链）。
 * 回合收束后开 [`WINDOW_MS`] 时间窗，窗内每拍评估；mismatch **首次出现即报**。
 *
 * ## ROI = 游戏自己的区域表（★用户提议「参考游戏绘制规则、像 HUD 那样免标定」）
 *
 * 不写死占位带、不需要人工标定：直接消费 `assets/config/regions_<platform>_<ver>(<w>x<h>).json`
 * 里**游戏 UI 自身**的区域定义（`coordinate_mode=relative_to_screen` 的 `*_ratio`）：
 * - 名条：`ally_pet_name` / `enemy_pet_name`（battle_7skills 为 `battle7_*`）
 * - 技能槽：`skill_1_name`..`skill_4_name`（battle）/ `battle7_skill_1_name`..`7`（7 技场景）
 * - 横幅：`ally_skill_banner` / `enemy_skill_banner`（同上带 battle7 前缀）
 * 这些表由 `loadCaptureRegions(natW,natH)` 按窗口原生分辨率解析（与横幅/首发识别同源，
 * 单一真相源）。旋转角（技能卡 2-4 实测 -6°）在脉冲路径无法去旋转 ⇒ 用旋转外接框
 * 扩边保证不裁字（近似口径见 buildVisionCheckItems 内注释与 DBT 登记）。
 *
 * 表缺失（未收录的分辨率）⇒ 该轮落 unknown 并留痕（不猜位置）。
 */
import { diagLog, type BannerPulseRegion } from './assistantCapture';
import { reportDiagnostic } from './assistantDiagnostics';
import { getProtocolSideTruth } from './protocolTruthFeed';
import { setLocalPanelGap } from './panelGaps';

/** 对拍 ROI 定义（客户区比例，0..1）。 */
export interface VisionCheckRoi {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 对拍 ROI 槽位角色（id 前缀 `vc_`，与横幅 ROI 同流但不进横幅解析）。 */
export const VC_PREFIX = 'vc_';
export const VC_IDS = {
  myPet: `${VC_PREFIX}my_name`,
  enemyPet: `${VC_PREFIX}enemy_name`,
  skillPrefix: `${VC_PREFIX}skill_`,
  allyBanner: `${VC_PREFIX}ally_banner`,
  enemyBanner: `${VC_PREFIX}enemy_banner`,
} as const;

/** 对拍订阅项（由区域表解算而来）。 */
export interface VisionCheckItem {
  id: string;
  rect: VisionCheckRoi;
  rotation?: number;
}

/**
 * 区域表 → 对拍订阅项（纯函数；免标定的实现单点）。
 *
 * @param regions 游戏区域表（`loadCaptureRegions` 产物）
 * @param prefix  场景前缀（`prefixOf(scene)`：`{ally:'battle7_ally_',enemy:'battle7_enemy_',skill:'battle7_skill_'}`）
 * @param maxSkills 该场景技能槽数（battle=4 / battle_7skills=7）
 */
export function buildVisionCheckItems(
  regions: Array<{
    id: string;
    ratio: { left_ratio: number; top_ratio: number; width_ratio: number; height_ratio: number; rotation?: number };
  }>,
  prefix: { ally: string; enemy: string; skill: string },
  maxSkills: number,
): VisionCheckItem[] {
  const byId = new Map(regions.map((r) => [r.id, r]));
  const out: VisionCheckItem[] = [];
  const push = (id: string, from: string): void => {
    const r = byId.get(from);
    if (!r) return;
    const { left_ratio, top_ratio, width_ratio, height_ratio, rotation } = r.ratio;
    if (!(width_ratio > 0) || !(height_ratio > 0)) return;
    // ★旋转角处理（脉冲路径无去旋转能力 ⇒ 用**旋转外接框扩边**保证文字不被裁）：
    // 技能卡 2-4 实测 rotation=-6°；外接框 = (w·cos + h·sin, h·cos + w·sin)，
    // 以原中心为锚并夹回 [0,1]。近似口径已登记（DBT：脉冲路径去旋转属后续债，
    // 收敛路径 = frame_pool 复用 lib.rs 的 crop_region_rotated 支持 per-ROI 角度）。
    let L = left_ratio;
    let T = top_ratio;
    let W = width_ratio;
    let H = height_ratio;
    if (typeof rotation === 'number' && Math.abs(rotation) > 0.01) {
      const rad = (Math.abs(rotation) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const w2 = width_ratio * cos + height_ratio * sin;
      const h2 = height_ratio * cos + width_ratio * sin;
      const cx = left_ratio + width_ratio / 2;
      const cy = top_ratio + height_ratio / 2;
      L = Math.max(0, cx - w2 / 2);
      T = Math.max(0, cy - h2 / 2);
      W = Math.min(1 - L, w2);
      H = Math.min(1 - T, h2);
    }
    out.push({ id, rect: { left: L, top: T, width: W, height: H } });
  };
  push(VC_IDS.myPet, `${prefix.ally}pet_name`);
  push(VC_IDS.enemyPet, `${prefix.enemy}pet_name`);
  for (let i = 1; i <= maxSkills; i += 1) push(`${VC_IDS.skillPrefix}${i}`, `${prefix.skill}${i}_name`);
  push(VC_IDS.allyBanner, `${prefix.ally}skill_banner`);
  push(VC_IDS.enemyBanner, `${prefix.enemy}skill_banner`);
  return out;
}

/** 面板侧期望（truth 直读；三项全空 ⇒ null，整轮跳过）。 */
export interface VisionExpectation {
  myPet: string;
  enemyPet: string;
  mySkills: string[];
}

export function buildExpectationFromTruth(): VisionExpectation | null {
  const my = getProtocolSideTruth('my');
  const enemy = getProtocolSideTruth('enemy');
  const exp: VisionExpectation = {
    myPet: (my?.activeName ?? '').trim(),
    enemyPet: (enemy?.activeName ?? '').trim(),
    mySkills: (my?.skillNames ?? []).filter(Boolean),
  };
  if (!exp.myPet && !exp.enemyPet && exp.mySkills.length === 0) return null;
  return exp;
}

// ── 纯函数（零依赖，node --test 直测） ─────────────────────────────

/** 归一化：去空白与常见 OCR 噪声符，统一宽度（比较用，不改显示）。 */
export function normalizeForCompare(text: string): string {
  return text
    .replace(/[\s\u3000]+/g, '')
    .replace(/[·・:：|｜,，.。"'`'"]/g, '')
    .replace(/[（(].*?[)）]/g, '')
    .trim();
}

/** 名字匹配（宽松容错）：归一化等价 / 互相含入 / 单字丢失容错（OCR 漏字常见）。 */
export function matchName(expected: string, seen: string): boolean {
  const e = normalizeForCompare(expected);
  const s = normalizeForCompare(seen);
  if (!e || !s) return false;
  if (e === s) return true;
  if (e.includes(s) || s.includes(e)) return true;
  if (e.length <= 8 && s.length <= 12) {
    for (let i = 0; i < e.length; i += 1) {
      if (s.includes(e.slice(0, i) + e.slice(i + 1))) return true;
    }
  }
  return false;
}

/** OCR 置信度地板：低于此值按「未观测」处理（宁缺勿错）。 */
export const OCR_CONF_FLOOR = 0.55;

export interface SeenFields {
  myPet?: string;
  enemyPet?: string;
  /** 技能槽逐槽 OCR 文本（下标 0 = 第 1 槽；空串 = 该槽无字）。 */
  skillSlots: string[];
  allyBanner?: string;
  enemyBanner?: string;
}

/** 脉冲 ROI 结果 → 画面侧观测（空文本/低置信 → undefined/空串，走 unknown）。 */
export function parsePulseToFields(regions: Array<Pick<BannerPulseRegion, 'id' | 'text' | 'conf'>>): SeenFields {
  const byId = new Map(regions.map((r) => [r.id, r]));
  const pick = (id: string): string | undefined => {
    const r = byId.get(id);
    if (!r || r.text == null) return undefined;
    const t = r.text.trim();
    if (!t) return undefined;
    if (r.conf != null && r.conf < OCR_CONF_FLOOR) return undefined;
    return t;
  };
  const slots: string[] = [];
  for (const r of regions) {
    if (!r.id.startsWith(VC_IDS.skillPrefix)) continue;
    const idx = Number(r.id.slice(VC_IDS.skillPrefix.length));
    if (!Number.isInteger(idx) || idx < 1) continue;
    const t = r.text?.trim() ?? '';
    const confOk = r.conf == null || r.conf >= OCR_CONF_FLOOR;
    slots[idx - 1] = confOk ? t : '';
  }
  for (let i = 0; i < slots.length; i += 1) if (slots[i] == null) slots[i] = '';
  return {
    myPet: pick(VC_IDS.myPet),
    enemyPet: pick(VC_IDS.enemyPet),
    skillSlots: slots,
    allyBanner: pick(VC_IDS.allyBanner),
    enemyBanner: pick(VC_IDS.enemyBanner),
  };
}

export interface FieldVerdict {
  field: 'myPet' | 'enemyPet' | 'mySkills';
  expected: string;
  seen: string;
  verdict: 'match' | 'mismatch' | 'unknown';
}

/**
 * 对拍核心（纯）：面板期望 vs 画面观测 → 逐字段三态。
 *
 * 技能面口径（用户 2026-11-14：「技能也还是不对」）：
 * - 画面侧 = 各技能槽 OCR 文本的集合；
 * - 面板侧 = 当前携带面（≤4 技）；
 * - **面板每个技能名都必须能在某个槽里匹配到**，缺一 ⇒ mismatch（报出缺哪个）；
 * - 画面槽全空 ⇒ unknown（没看见 = 不判）。
 */
export function compareExpectation(expected: VisionExpectation, seen: SeenFields): FieldVerdict[] {
  const out: FieldVerdict[] = [];
  const one = (field: 'myPet' | 'enemyPet', exp: string, saw?: string): void => {
    if (!exp) {
      out.push({ field, expected: '', seen: saw ?? '', verdict: 'unknown' });
      return;
    }
    if (saw == null) {
      out.push({ field, expected: exp, seen: '', verdict: 'unknown' });
      return;
    }
    out.push({ field, expected: exp, seen: saw, verdict: matchName(exp, saw) ? 'match' : 'mismatch' });
  };
  one('myPet', expected.myPet, seen.myPet);
  one('enemyPet', expected.enemyPet, seen.enemyPet);

  const slots = (seen.skillSlots ?? []).map((s) => s.trim()).filter(Boolean);
  if (expected.mySkills.length === 0) {
    out.push({ field: 'mySkills', expected: '', seen: slots.join('、'), verdict: 'unknown' });
  } else if (slots.length === 0) {
    out.push({ field: 'mySkills', expected: expected.mySkills.join('、'), seen: '', verdict: 'unknown' });
  } else {
    const missing = expected.mySkills.filter((n) => !slots.some((s) => matchName(n, s)));
    out.push({
      field: 'mySkills',
      expected: expected.mySkills.join('、'),
      seen: slots.join('、'),
      verdict: missing.length === 0 ? 'match' : 'mismatch',
    });
  }
  return out;
}

/** 有可比结论（供消费侧判断本拍是否「有信息」）。 */
export function hasComparableVerdict(
  verdicts: Array<{ verdict: 'match' | 'mismatch' | 'unknown' }>,
): boolean {
  return verdicts.some((v) => v.verdict !== 'unknown');
}

/** 本拍观测里是否有任何可用文本（决定是否计入采样）。 */
export function hasAnyText(seen: SeenFields): boolean {
  return (
    seen.myPet != null
    || seen.enemyPet != null
    || (seen.skillSlots ?? []).some((s) => s.trim() !== '')
  );
}

// ── 采样窗（由 watcher 脉冲驱动） ─────────────────────────────────

/** 采样窗：回合收束后的观察时长（覆盖技能区/横幅任意出现时刻）。 */
export const WINDOW_MS = 6000;
/** 判「一致」所需最少可用采样数（窗内），不足则结论标 weak。 */
export const MIN_SAMPLES = 4;
/** watcher 实际采样节拍（ADR-084 `WATCH_INTERVAL_MS`）——守卫测试锁 ≤250ms。 */
export const POLL_INTERVAL_MS = 120;

interface RoundProbe {
  round: number;
  openedAtMs: number;
  firstSightingMs: number | null;
  samples: number;
  matchN: number;
  misN: number;
  unkN: number;
  reported: Set<string>;
  lastSeen: SeenFields | null;
}

let probe: RoundProbe | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let lastCheckedRound = -1;
/** ADR-357：连续「无可用观测」回合数（≥3 上面板缺口；有观测即清零）。 */
let visionUnknownStreak = 0;
let sessionGeneration = 0;

/**
 * 回合收束 → 开一个对拍窗（由 watcher 脉冲填充；窗末自动收束出摘要）。
 * `_processName` 仅为签名兼容（本实现不自己抓帧，采样来自共享脉冲流）。
 */
export async function runVisionCrossCheck(_processName: string, round: number): Promise<void> {
  if (round <= 0 || round === lastCheckedRound) return;
  lastCheckedRound = round;
  if (probe) closeRound(probe.round); // 兜底：上一窗未收先收
  probe = {
    round,
    openedAtMs: Date.now(),
    firstSightingMs: null,
    samples: 0,
    matchN: 0,
    misN: 0,
    unkN: 0,
    reported: new Set(),
    lastSeen: null,
  };
  const gen = sessionGeneration;
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    if (gen !== sessionGeneration) return;
    closeRound(round);
  }, WINDOW_MS);
  diagLog(
    'vision-check',
    `R${round} 对拍窗开启（${WINDOW_MS}ms；ROI 来自游戏区域表；采样=watcher ${POLL_INTERVAL_MS}ms 脉冲）`,
  );
}

/** 对拍窗是否开启（★性能护栏：仅在窗内把对拍 ROI 并入 watcher 订阅）。 */
export function isVisionCheckWindowOpen(): boolean {
  return probe != null;
}

/** 脉冲消费（由 assistantBannerWatch 的 EV_FRAME_CHANGED 分支调用）。 */
export function consumeVisionCheckPulse(
  regions: Array<Pick<BannerPulseRegion, 'id' | 'text' | 'conf'>>,
): void {
  const p = probe;
  if (!p) return;
  if (!regions.some((r) => r.id.startsWith(VC_PREFIX))) return;
  const seen = parsePulseToFields(regions);
  if (!hasAnyText(seen)) return; // 本拍无可用观测（空/低置信）——不计采样
  const exp = buildExpectationFromTruth();
  if (!exp) return; // 面板未知 ⇒ 无可对拍
  p.samples += 1;
  if (p.firstSightingMs == null) p.firstSightingMs = Date.now() - p.openedAtMs;
  p.lastSeen = seen;
  for (const v of compareExpectation(exp, seen)) {
    if (v.verdict === 'match') p.matchN += 1;
    else if (v.verdict === 'unknown') p.unkN += 1;
    else {
      p.misN += 1;
      if (!p.reported.has(v.field)) {
        p.reported.add(v.field);
        const latency = Date.now() - p.openedAtMs;
        diagLog(
          'vision-check',
          `R${p.round} 对拍✗ ${v.field} 面板=「${v.expected}」画面OCR=「${v.seen.slice(0, 28)}」（收束后 ${latency}ms，第 ${p.samples} 次采样）`,
        );
        reportDiagnostic({
          event: 'vision_cross_check_mismatch',
          level: 'warning',
          summary: `R${p.round} 画面与面板不一致（${v.field}）：面板=「${v.expected}」画面OCR=「${v.seen.slice(0, 60)}」`,
          context: {
            round: p.round,
            field: v.field,
            expected: v.expected,
            seen: v.seen,
            latencyMs: latency,
            samples: p.samples,
          },
        });
      }
    }
  }
}

/** 收束对拍窗 → 摘要留痕（无采样 ⇒ 明确 unknown，不报警）。 */
function closeRound(round: number): void {
  const p = probe;
  if (!p || p.round !== round) return;
  probe = null;
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  if (p.samples === 0) {
    diagLog(
      'vision-check',
      `R${round} 对拍：无可用画面观测（unknown）——区域表未覆盖当前分辨率/游戏窗不在/watcher 未订阅`,
    );
    // ★ ADR-357：连续无观测上图（局20 实测 37 回合全 unknown 但面板零提示——用户无法
    // 判断「视觉没看」还是「看了没问题」）。单回合 unknown 不报，连续 3 回合才上图。
    visionUnknownStreak += 1;
    if (visionUnknownStreak >= 3) {
      setLocalPanelGap(
        'vision_check_blind',
        `视觉对拍连续 ${visionUnknownStreak} 回合无观测（小字读不出/窗口不符）——画面与面板未做交叉核对`,
      );
    }
    reportDiagnostic({
      event: 'vision_cross_check_unknown',
      level: 'info',
      summary: `R${round} 对拍无可用观测（unknown，不判对错）`,
      context: { round, samples: 0 },
    });
    return;
  }
  const latency = p.firstSightingMs ?? -1;
  visionUnknownStreak = 0;
  setLocalPanelGap('vision_check_blind', null);
  const weak = p.samples < MIN_SAMPLES;
  // ★ ADR-357：**画面与面板不一致 ⇒ 上面板缺口**（视觉零权级：只报冲突，不写任何字段，
  // L1-020）。用户「视觉按理说能看出来不对」——之前只落 diagnostic（界面上看不到），
  // 现在玩家在面板上直接看到「画面与面板不一致」提示。
  if (p.misN > 0) {
    setLocalPanelGap(
      'vision_check_mismatch',
      `画面与面板不一致 ${p.misN} 处（R${round}；面板值可能有误，详见诊断上报）`,
    );
  } else {
    setLocalPanelGap('vision_check_mismatch', null);
  }
  diagLog(
    'vision-check',
    `R${round} 对拍：✓${p.matchN} ✗${p.misN} ?${p.unkN} ｜采样 ${p.samples} 拍，首见 ${latency}ms`
      + (weak ? '（weak：采样偏少）' : '')
      + ` ｜末次画面=${JSON.stringify(p.lastSeen)}`,
  );
  if (p.misN === 0) {
    reportDiagnostic({
      event: 'vision_cross_check_pass',
      level: 'info',
      summary: `R${round} 对拍一致（采样 ${p.samples}，首见 ${latency}ms${weak ? '，weak' : ''}）`,
      context: { round, samples: p.samples, latencyMs: latency, matches: p.matchN, unknowns: p.unkN, weak },
    });
  }
}

/** 会话边界复位（新对局由 poller 调；代际自增让在途窗自然失效）。 */
export function resetVisionCrossCheckForNewGame(): void {
  lastCheckedRound = -1;
  visionUnknownStreak = 0;
  probe = null;
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  sessionGeneration += 1;
}
